import {ProjectionLimit} from './conversation.mjs';

const maxExportBytes=128*1024*1024;
export function mergedPathCoverage(model,observations){
  const complete=new Set(observations.filter(s=>s.coverage.activePath==='observed-complete').map(s=>s.digest));
  return model.paths.some(p=>p.label==='Active path'&&complete.has(p.digest)&&
    p.ids.length===model.active.length&&p.ids.every((id,i)=>id===model.active[i]))?'observed-complete':'partial';
}
const boundary=(observations,key,latest=false)=>{
  const values=observations.map(s=>s[key]).filter(v=>v!=null).sort((a,b)=>Date.parse(a)-Date.parse(b));
  return (latest?values.at(-1):values[0])??null;
};

// Export the durable active path, not the UI preview or all historical branches.
// readPayloads yields integrity-checked JSON bytes in the requested key order.
export async function serializeMergedExport(model,observations,readPayloads,{maxBytes=maxExportBytes,exportedAt=new Date().toISOString(),renderedEvidence={legacy:[],observations:[],excerpts:[]}}={}){
  const byId=new Map(model.entities.map(e=>[e.id,e]));
  const entries=model.active.map(id=>{
    const e=byId.get(id);
    if(!e?.key||!e.observations.length)throw Error('Missing archived message identity');
    return e;
  });
  const activePath=entries.map((_,i)=>'m'+i);
  const header={schemaVersion:1,format:'merged-conversation',source:model.source,title:model.title,
    createdAt:boundary(observations,'createdAt'),updatedAt:boundary(observations,'updatedAt',true),exportedAt,
    capture:{method:'derived-merge',freshness:'unverified',observationCount:observations.length,messageCount:entries.length},
    coverage:{activePath:mergedPathCoverage(model,observations),revisions:'excluded',assets:'reference-only'},
    activePath,revisions:[],renderedEvidence,provenance:Object.fromEntries(entries.map((e,i)=>[activePath[i],e.observations.at(-1)]))};
  const prefix=JSON.stringify(header).slice(0,-1)+',"messages":{',suffix='}}\n';
  let bytes=Buffer.byteLength(prefix)+Buffer.byteLength(suffix),i=0;
  const chunks=[prefix];
  if(bytes>maxBytes)throw new ProjectionLimit('Merged export exceeds byte budget');
  for await(const payload of readPayloads(entries.map(e=>e.key))){
    if(i>=entries.length||!Buffer.isBuffer(payload))throw Error('Invalid archived payload sequence');
    const label=(i?',':'')+JSON.stringify(activePath[i])+':';
    bytes+=Buffer.byteLength(label)+payload.length;
    if(bytes>maxBytes)throw new ProjectionLimit('Merged export exceeds byte budget');
    chunks.push(label,payload.toString('utf8'));i++;
  }
  if(i!==entries.length)throw Error('Incomplete archived payload sequence');
  chunks.push(suffix);
  return chunks.join('');
}
