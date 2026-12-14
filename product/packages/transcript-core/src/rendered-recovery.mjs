import {plainPrompt,normalizeEvidence,cleanRenderedExcerpt,conversationTurns} from './rendered-evidence.mjs';
import {createRenderedExcerptSelector} from './rendered-surface.mjs';

const lexical=(a,b)=>a<b?-1:a>b?1:0;
const boundaryRank=row=>row.boundary==='next-known-prompt'?1:0;
const preference=(a,b)=>boundaryRank(b.row)-boundaryRank(a.row)||
  Number(!!b.row.presentation)-Number(!!a.row.presentation)||
  b.text.length-a.text.length||lexical(b.row.observedAt,a.row.observedAt)||
  lexical(a.row.sourceObservation,b.row.sourceObservation);

// Resolve a display preference, NOT provider identity. Incompatible evidence
// must not erase a readable candidate; preserve it as an explicitly unverified
// alternative. All raw observations remain available independently.
function resolveCandidates(byText){
  const variants=[...byText.values()];
  const strongest=Math.max(...variants.map(v=>boundaryRank(v.row)));
  const bounded=variants.filter(v=>boundaryRank(v.row)===strongest);
  const structured=bounded.some(v=>v.row.presentation);
  const ordered=bounded.filter(v=>!structured||v.row.presentation).sort((a,b)=>lexical(a.text,b.text));
  // An intermediate hydration or stream state can be a strict prefix.
  // Select a maximal interval, rather than the shortest observed state.
  const maximal=ordered.filter((v,i)=>!ordered[i+1]?.text.startsWith(v.text));
  const primary=maximal.sort(preference)[0];
  const alternatives=variants.filter(v=>v!==primary).sort(preference);
  // All raw observations are exported separately. Bound duplicate excerpt
  // payloads and report the actual number of observed textual variants.
  return {...primary.row,variantCount:variants.length,alternatives:alternatives.slice(0,3).map(v=>v.row)};
}

// A matching prompt is an anchor, not an assistant identity. Require two
// consecutive unique archived user prompts in the observed order. A terminal
// excerpt has no verified end boundary. Ambiguous anchors remain raw; multiple
// independently matched intervals remain readable with explicit uncertainty.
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
  const missing=new Set(conversationTurns(entries).filter(t=>!t.replies.length).map(t=>t.user.id));
  const candidates=new Map();
  function offer(index,start,end,observation,boundary,select){
    const anchor=eligible.get(index);if(!anchor||!missing.has(anchor.e.id))return;
    if(anchor.e.message.createdAt&&Date.parse(observation.observedAt)<Date.parse(anchor.e.message.createdAt))return;
    const raw=observation.text.slice(start,end),text=cleanRenderedExcerpt(raw);if(!text)return;
    const presentation=select(text,start+raw.indexOf(text));
    const row={anchorId:anchor.e.message.providerId,prompt:anchor.prompt,text,observedAt:observation.observedAt,sourceObservation:observation.key,identity:'unverified',boundary,...(presentation?{presentation}:{})};
    const normalized=normalizeEvidence(text);
    let byText=candidates.get(index);if(!byText)candidates.set(index,byText=new Map());
    const candidate={row,text:normalized},previous=byText.get(normalized);
    // Equivalent text is not an independent authority for the rich tree.
    // Prefer the observation that actually carries its presentation.
    const quality=previous?Number(!!previous.row.presentation)-Number(!!row.presentation):0;
    if(!previous||quality<0||quality===0&&preference(candidate,previous)<0)byText.set(normalized,candidate);
  }
  for(const observation of observations){
    const lines=observation.text.split('\n'),normalized=lines.map(normalizeEvidence),positions=new Map();
    const select=createRenderedExcerptSelector(observation.presentation);
    const offsets=[0];for(const line of lines)offsets.push(offsets.at(-1)+line.length+1);
    offsets[offsets.length-1]=observation.text.length;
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
      offer(i,offsets[left.end+1],offsets[right.start],observation,'next-known-prompt',select);
      if(n+2===ordered.length&&j===users.length-1)
        offer(j,offsets[right.end+1],observation.text.length,observation,'tail-end-unverified',select);
    }
  }
  return [...candidates].sort((a,b)=>a[0]-b[0]).map(([,byText])=>resolveCandidates(byText));
}
