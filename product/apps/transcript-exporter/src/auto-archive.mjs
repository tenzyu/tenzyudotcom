import {conversationId,visibleSnapshot,historyCursor} from './capture.mjs';
import {assembleChatGPT,matchRequest} from '../../../packages/transcript-core/src/chatgpt.mjs';
import {semanticDigest,isConversationMessage} from '../../../packages/transcript-core/src/index.mjs';

const maxBytes=32*1024*1024;
export function createAutoArchive({url,read,enqueue,now=()=>new Date().toISOString()}){
  let current=null,lastRendered=null,networkError=null;
  function route(){
    const id=conversationId(url());
    if(id!==current?.id){
      const prior=lastRendered&&lastRendered.id!==id?lastRendered.ids:[];
      current=id?{id,epoch:crypto.randomUUID(),records:new Map(),bytes:0,prior:new Set(prior),visibleIds:[],lastDom:null,lastNetwork:null}:null;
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
    // A changed root begins a new observed epoch, not a union of incompatible pages.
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
    const c=route();
    if(!c)return null;
    const state=read();
    if(route()!==c)return null;
    const ids=state?.conversationId===c.id&&Array.isArray(state.rows)?state.rows.map(r=>r.id):[];
    // Old DOM during SPA navigation is not evidence for the new conversation.
    const usableDom=ids.length>0&&!ids.some(id=>c.prior.has(id));
    const samePath=usableDom&&ids.length===c.visibleIds.length&&ids.every((id,i)=>id===c.visibleIds[i]);
    const metadata={id:crypto.randomUUID(),exportedAt:now()};
    let dom=null,domDigest=null;
    if(usableDom){
      c.prior.clear();c.visibleIds=ids;lastRendered={id:c.id,ids};
      dom=visibleSnapshot({...metadata,...state});
      domDigest=await semanticDigest(dom);
    }
    if(route()!==c)return null;
    let network=null,networkDigest=null;
    networkError=null;
    if(c.records.size){
      try{
        const candidate=assembleChatGPT({...metadata,conversationId:c.id,tabId:0,epoch:c.epoch,captures:[...c.records.values()]});
        const path=candidate.activePath.map(key=>candidate.messages[key]).filter(isConversationMessage).map(m=>m.providerId);
        // A validated response chain has its own identity and coverage evidence.
        // DOM agreement, when available, remains a guard against stale branch data.
        if(path.length&&(!usableDom||ids.length<=path.length&&ids.every((id,i)=>id===path[path.length-ids.length+i]))){
          network=candidate;networkDigest=await semanticDigest(candidate);
        }else networkError='Observed path differs from rendered messages';
      }catch(error){networkError=String(error.message??error);}
    }
    if(route()!==c)return null;
    // Network data wins on first observation. A same-path DOM edit must not be lost
    // even when a new network revision or older page arrives at the same time.
    const changedDom=dom!==null&&domDigest!==c.lastDom;
    const keepDomEdit=c.lastDom!==null&&changedDom&&samePath;
    let result=null;
    if(network&&networkDigest!==c.lastNetwork){
      const digest=await enqueue(network);
      c.lastNetwork=networkDigest;
      result={digest,coverage:network.coverage.activePath};
    }
    if(changedDom&&(!result||keepDomEdit)){
      const digest=await enqueue(dom);
      result={digest,coverage:dom.coverage.activePath};
    }
    if(dom!==null)c.lastDom=domDigest;
    return result;
  }
  return {route,receive,reconcile,networkError:()=>networkError,cursor:()=>{const c=route();return c?historyCursor([...c.records.values()]):undefined;}};
}
