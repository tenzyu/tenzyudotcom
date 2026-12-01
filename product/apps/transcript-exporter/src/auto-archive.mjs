import {conversationId,historyCursor} from './capture.mjs';
import {assembleChatGPT,matchRequest} from '../../../packages/transcript-core/src/chatgpt.mjs';
import {semanticDigest,isConversationMessage} from '../../../packages/transcript-core/src/index.mjs';

const maxBytes=32*1024*1024;
export function createAutoArchive({url,read,enqueue,now=()=>new Date().toISOString()}){
  let current=null,lastRendered=null,networkError=null;
  function route(){
    const id=conversationId(url());
    if(id!==current?.id){
      const prior=lastRendered&&lastRendered.id!==id?lastRendered.ids:[];
      current=id?{id,epoch:crypto.randomUUID(),records:new Map(),bytes:0,prior:new Set(prior),lastNetwork:null,snapshot:null}:null;
      networkError=null;
    }
    return current;
  }
  function receive(record){
    const c=route(),match=matchRequest(record);
    if(!c||match?.conversationId!==c.id||record.status!==200||typeof record.response!=='string')return false;
    const key=match.kind+':'+(match.cursor??'');
    const old=c.records.get(key);
    if(old?.responseText===record.response)return true;
    const bytes=new TextEncoder().encode(record.response).byteLength;
    if(bytes>20*1024*1024)return false;
    let response;
    try{response=JSON.parse(record.response);}catch{return false;}
    if(match.kind==='initial'&&old){
      c.records.clear();c.bytes=0;c.epoch=crypto.randomUUID();
    }
    const previous=c.records.get(key);
    if(c.records.size>=128&&!previous||c.bytes-(previous?.bytes??0)+bytes>maxBytes)return false;
    c.bytes+=bytes-(previous?.bytes??0);
    c.records.set(key,{url:record.url,method:record.method,status:200,tabId:0,epoch:c.epoch,response,responseText:record.response,bytes});
    return true;
  }
  async function reconcile(){
    const c=route();if(!c)return null;
    const state=read();if(route()!==c)return null;
    const ids=state?.conversationId===c.id&&Array.isArray(state.rows)?state.rows.map(r=>r.id):[];
    const usableDom=ids.length>0&&!ids.some(id=>c.prior.has(id));
    if(usableDom){c.prior.clear();lastRendered={id:c.id,ids};}
    networkError=null;
    if(!c.records.size){networkError='Waiting for an observed conversation response';return null;}
    let candidate,digest;
    try{
      candidate=assembleChatGPT({id:crypto.randomUUID(),exportedAt:now(),conversationId:c.id,tabId:0,epoch:c.epoch,captures:[...c.records.values()]});
      const path=candidate.activePath.map(key=>candidate.messages[key]).filter(isConversationMessage).map(m=>m.providerId);
      if(!path.length||usableDom&&!(ids.length<=path.length&&ids.every((id,i)=>id===path[path.length-ids.length+i])))throw Error('Observed path differs from rendered messages');
      digest=await semanticDigest(candidate);
    }catch(e){networkError=String(e.message??e);return null;}
    if(route()!==c)return null;
    if(digest===c.lastNetwork)return null;
    const receipt=await enqueue(candidate);c.lastNetwork=digest;c.snapshot=candidate;
    return {digest:receipt,coverage:candidate.coverage.activePath,snapshot:candidate};
  }
  return {route,receive,reconcile,networkError:()=>networkError,snapshot:()=>route()?.snapshot??null,cursor:()=>{const c=route();return c?historyCursor([...c.records.values()]):undefined;}};
}
