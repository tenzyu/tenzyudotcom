import {plainPrompt,normalizeEvidence,cleanRenderedExcerpt,hasReadableAssistant} from './rendered-evidence.mjs';
import {createRenderedExcerptSelector} from './rendered-surface.mjs';

// A matching prompt is an anchor, not an assistant identity. Require two
// consecutive unique archived user prompts in the observed order. A terminal
// excerpt has no verified end boundary. Keep conflicting variants unbound.
export function recoverRenderedExcerpts(entries,observations,known=entries){
  const users=entries.filter(e=>e.message.role==='user');
  const owners=new Map();
  for(const {message} of known){
    const prompt=plainPrompt(message);if(!prompt)continue;
    if(!owners.has(prompt))owners.set(prompt,new Set());
    owners.get(prompt).add(message.providerId);
  }
  const activeCounts=new Map();
  for(const e of users){const p=plainPrompt(e.message);if(p)activeCounts.set(p,(activeCounts.get(p)??0)+1);}
  const eligible=new Map(),prefixes=new Map();
  for(const [index,e] of users.entries()){
    const prompt=plainPrompt(e.message);
    if(!prompt||owners.get(prompt)?.size!==1||activeCounts.get(prompt)!==1)continue;
    eligible.set(index,{prompt,e});
    const first=prompt.split(' ')[0];
    if(!prefixes.has(first))prefixes.set(first,[]);
    prefixes.get(first).push([index,prompt]);
  }
  const missing=new Set();
  let user=null,answered=false;
  for(const e of entries){
    if(e.message.role==='user'){
      if(user&&!answered)missing.add(user.id);
      user=e;answered=false;
    }else if(hasReadableAssistant(e.message))answered=true;
  }
  if(user&&!answered)missing.add(user.id);
  const candidates=new Map();
  function offer(index,raw,observation,boundary,select){
    const anchor=eligible.get(index);if(!anchor||!missing.has(anchor.e.id))return;
    if(anchor.e.message.createdAt&&Date.parse(observation.observedAt)<Date.parse(anchor.e.message.createdAt))return;
    const text=cleanRenderedExcerpt(raw);if(!text)return;
    const presentation=select(text);
    const row={anchorId:anchor.e.message.providerId,prompt:anchor.prompt,text,observedAt:observation.observedAt,sourceObservation:observation.key,identity:'unverified',boundary,...(presentation?{presentation}:{})};
    const previous=candidates.get(index);
    if(previous===null)return;
    if(!previous){candidates.set(index,row);return;}
    const old=normalizeEvidence(previous.text),next=normalizeEvidence(text);
    if(next===old){if((boundary==='next-known-prompt'&&previous.boundary!==boundary)||boundary===previous.boundary&&row.presentation&&!previous.presentation)candidates.set(index,row);return;}
    if(previous.boundary==='next-known-prompt'&&boundary==='next-known-prompt'){candidates.set(index,null);return;}
    if(next.startsWith(old+' ')||text.startsWith(previous.text)){if(previous.boundary==='next-known-prompt'&&boundary!==previous.boundary)return;candidates.set(index,row);}
    else if(!(old.startsWith(next+' ')||previous.text.startsWith(text)))candidates.set(index,null);
  }
  for(const observation of observations){
    const lines=observation.text.split('\n'),normalized=lines.map(normalizeEvidence),positions=new Map();
    const select=createRenderedExcerptSelector(observation.presentation);
    for(let start=0;start<lines.length;start++){
      const first=normalized[start];if(!first)continue;
      const options=prefixes.get(first.split(' ')[0]);if(!options)continue;
      for(const [index,prompt] of options){
        if(first!==prompt&&!prompt.startsWith(first+' '))continue;
        let joined='';
        for(let end=start;end<lines.length&&end<start+128;end++){
          if(!normalized[end])continue;
          joined+=(joined?' ':'')+normalized[end];
          if(joined===prompt){
            if(positions.has(index))positions.set(index,null);
            else positions.set(index,{start,end});
            break;
          }
          if(!prompt.startsWith(joined+' '))break;
        }
      }
    }
    const ordered=[...positions].filter(([,v])=>v).sort((a,b)=>a[1].start-b[1].start);
    // A repeated or reversed known prompt makes this observation ambiguous.
    if([...positions.values()].some(v=>v===null)||ordered.some(([i],n)=>n&&ordered[n-1][0]>=i))continue;
    for(let n=0;n+1<ordered.length;n++){
      const [i,left]=ordered[n],[j,right]=ordered[n+1];
      if(j!==i+1||left.end>=right.start)continue;
      offer(i,lines.slice(left.end+1,right.start).join('\n'),observation,'next-known-prompt',select);
      if(n+2===ordered.length&&j===users.length-1)
        offer(j,lines.slice(right.end+1).join('\n'),observation,'tail-end-unverified',select);
    }
  }
  return [...candidates].sort((a,b)=>a[0]-b[0]).flatMap(([,row])=>row?[row]:[]);
}
