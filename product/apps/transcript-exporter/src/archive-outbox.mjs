import {semanticDigest,validateSnapshot} from '../../../packages/transcript-core/src/index.mjs';

const prefix='pending:';
const limit=128;
const maxBytes=32*1024*1024;
export function createOutbox({get,set,remove,keys,deliver}){
  let draining=null;
  async function enqueue(snapshot){
    validateSnapshot(snapshot);
    const digest=await semanticDigest(snapshot),key=prefix+digest;
    if(await get(key,null))return digest;
    const body=JSON.stringify(snapshot);
    if(new TextEncoder().encode(body).byteLength>maxBytes)throw new Error('Snapshot exceeds outbox byte limit');
    if((await keys()).filter(k=>k.startsWith(prefix)).length>=limit)throw new Error('Archive outbox full; connect the local receiver');
    await set(key,body);
    return digest;
  }
  async function drain(){
    for(const key of (await keys()).filter(k=>/^pending:[a-f0-9]{64}$/.test(k)).sort()){
      const body=await get(key,null);
      if(body===null)continue;
      const digest=key.slice(prefix.length);
      const receipt=await deliver(body);
      if(receipt?.digest!==digest||receipt.ok!==true)throw new Error('Archive receipt mismatch');
      await remove(key);
    }
  }
  return {enqueue,flush:()=>draining??=(drain().finally(()=>{draining=null;})),
    count:async()=>(await keys()).filter(k=>k.startsWith(prefix)).length};
}
