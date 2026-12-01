export function eventKind(message){
  if(message.parts.some(p=>p.kind==='tool-call'||p.kind==='tool-result'))return 'tools';
  if(message.parts.some(p=>p.kind==='commentary'))return 'activity';
  return 'messages';
}
export function partData(part){
  try{const data=JSON.parse(part.text);return data&&typeof data==='object'&&!Array.isArray(data)?data:null;}catch{return null;}
}
export function toolLabel(part){
  const data=partData(part);
  if(!data)return part.kind==='tool-call'?'Tool call':'Tool result';
  let payload;try{payload=JSON.parse(data.text);}catch{}
  const path=typeof payload?.path==='string'?payload.path:null;
  const tool=typeof data.tool==='string'?data.tool:'';
  if(path){
    const parts=path.split('/').filter(Boolean);
    const operation=parts.at(-1);
    if(operation&&/^[\w.-]{1,80}$/.test(operation))return (parts.length>2?parts[0]+' / ':'')+operation;
  }
  return tool|| (part.kind==='tool-call'?'Tool call':'Tool result');
}
export function timelineRows(entries,{filter='all',query='',matches:matchedKeys=null}={}){
  const needle=query.trim().toLowerCase(),rows=[];
  let previousWasTool=false;
  for(const entry of entries){
    const m=entry.message,kind=eventKind(m);
    const matches=filter==='all'||filter===kind||filter==='files'&&m.parts.some(p=>p.kind==='file'||p.kind==='image')||filter==='reading'&&kind==='messages';
    if(!matches||needle&&!matchedKeys?.has(entry.key)&&!JSON.stringify(m).toLowerCase().includes(needle)){if(kind!=='tools')previousWasTool=false;continue;}
    if(kind==='tools'){
      const prev=rows.at(-1);
      if(previousWasTool&&prev?.kind==='tools')prev.entries.push(entry);
      else rows.push({id:'tools:'+entry.id,kind,entries:[entry]});
    }else rows.push({id:entry.id,kind,entries:[entry]});
    previousWasTool=kind==='tools';
  }
  return rows;
}
export function activitySummary(entries){
  let calls=0,results=0,omitted=0;const tools=new Set();
  for(const {message} of entries)for(const p of message.parts){
    if(p.kind==='tool-call'){calls++;tools.add(toolLabel(p));}
    if(p.kind==='tool-result')results++;
    if((p.kind==='tool-call'||p.kind==='tool-result')&&(p.availability!=='inline'||partData(p)?.omitted))omitted++;
  }
  return {calls,results,omitted,tools:[...tools]};
}
