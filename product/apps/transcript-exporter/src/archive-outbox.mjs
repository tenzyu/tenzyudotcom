import {semanticDigest,validateSnapshot} from '../../../packages/transcript-core/src/index.mjs';

const prefix='pending:';
const maxEntries=128,maxBytes=32*1024*1024,maxPendingBytes=64*1024*1024;
const pending=/^pending:([a-f0-9]{64}):([0-9]+)$/;
export function createOutbox({get,set,remove,keys,deliver}){
  let draining=null,requested=false;
  const entries=async()=>(await keys()).map(key=>({key,match:pending.exec(key)})).filter(e=>e.match);
  async function enqueue(snapshot){
    validateSnapshot(snapshot);
    const digest=await semanticDigest(snapshot),existing=await entries();
    if(existing.some(e=>e.match[1]===digest))return digest;
    const body=JSON.stringify(snapshot),bytes=new TextEncoder().encode(body).byteLength;
    if(bytes>maxBytes)throw new Error('Snapshot exceeds outbox byte limit');
    if(existing.length>=maxEntries||existing.reduce((sum,e)=>sum+Number(e.match[2]),0)+bytes>maxPendingBytes)
      throw new Error('Archive outbox full; connect the local receiver');
    await set(prefix+digest+':'+bytes,body);
    return digest;
  }
  async function drain(){
    let acknowledged=0;
    for(const {key,match} of await entries()){
      const body=await get(key,null);
      if(body===null)continue;
      const receipt=await deliver(body);
      if(receipt?.digest!==match[1]||receipt.ok!==true)throw new Error('Archive receipt mismatch');
      await remove(key);acknowledged++;
    }
    return acknowledged;
  }
  function flush(){
    requested=true;
    if(!draining)draining=(async()=>{
      let acknowledged=0;
      do{requested=false;acknowledged+=await drain();}while(requested);
      return acknowledged;
    })().finally(()=>{draining=null;});
    return draining;
  }
  return {enqueue,flush,count:async()=>(await entries()).length};
}
