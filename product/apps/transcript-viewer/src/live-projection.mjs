// One timeline. Durable identities dominate provisional observations. Anonymous
// rendered text is not a message; it may only extend a uniquely matched suffix.
const normalize=s=>String(s??'').replace(/\s+/gu,' ').trim();
function normalizedOffsets(value){
  const tokens=[...value.matchAll(/\S+/gu)],ends=[];let text='';
  for(const token of tokens){if(text)text+=' ';text+=token[0];ends.push([text.length,token.index+token[0].length]);}
  return {text,ends};
}
const messageText=m=>m.parts.filter(p=>['markdown','writing-block','code'].includes(p.kind)&&p.availability==='inline').map(p=>p.text).join('\n');
function plain(m){
  if(!['user','assistant'].includes(m.role)||!m.parts.length||m.parts.some(p=>p.kind!=='markdown'||p.availability!=='inline'))return null;
  const text=messageText(m);
  // Do not guess how rich markup, code, Markdown structure or links materialize.
  return /[<>{}\x60*_\[\]#|]/.test(text)?null:normalize(text);
}
export function reconcileLive(entries,frame,{known=entries,allow=true}={}){
  if(!allow||!frame)return {entries,pending:0,tail:'',state:'offline'};
  const ids=new Set(known.map(e=>e.message.providerId)),activeIds=new Set(entries.map(e=>e.message.providerId));
  const visible=entries.filter(e=>['user','assistant'].includes(e.message.role));
  const last=visible.at(-1)?.message.providerId;
  let candidates=frame.rows??[];
  // Network snapshots and identified DOM previews may contain old history.
  // Require overlap with the last archived visible message before extending it.
  if(last&&frame.source!=='observed-stream'){
    const anchor=candidates.findIndex(r=>r.id===last);
    candidates=anchor<0?[]:candidates.slice(anchor+1);
  }
  const pending=[];
  for(const row of candidates){
    if(ids.has(row.id)||activeIds.has(row.id)||!row.text)continue;
    ids.add(row.id);
    pending.push({id:'live:'+row.id,provisional:true,observations:[],message:{providerId:row.id,role:row.role,createdAt:null,parentProviderId:null,hasVersions:false,parts:[{kind:'markdown',text:row.text,language:null,availability:'inline'}]}});
  }
  const merged=pending.length?[...entries,...pending]:entries;
  let tail='',state=frame.generating?'generating':'connected';
  if(frame.renderedTail){
    const recent=merged.filter(e=>['user','assistant'].includes(e.message.role)).slice(-2);
    const anchors=recent.map(e=>plain(e.message));
    const anchor=anchors.length===2&&anchors.every(Boolean)?anchors.join(' '):null;
    const raw=frame.renderedTail.text,{text,ends}=normalizedOffsets(raw);
    if(anchor){
      const start=text.indexOf(anchor);
      if(start>=0&&text.indexOf(anchor,start+1)<0&&(!start||text[start-1]===' ')&&(start+anchor.length===text.length||text[start+anchor.length]===' ')){
        const end=ends.find(([offset])=>offset===start+anchor.length)?.[1];
        if(end!==undefined)tail=raw.slice(end).trim();
        state=tail?'unbound-tail':state;
      }else if(!pending.length)state='unaligned';
    }else if(!pending.length)state='unaligned';
  }
  return {entries:merged,pending:pending.length,tail,state};
}
