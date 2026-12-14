import {conversationId,historyCursor} from './capture.mjs';
import {assembleChatGPT,matchRequest,decodeObservedResponse} from '../../../packages/transcript-core/src/chatgpt.mjs';
import {semanticDigest,isConversationMessage} from '../../../packages/transcript-core/src/index.mjs';

const maxBytes=32*1024*1024;
export function createAutoArchive({url,read,enqueue,now=()=>new Date().toISOString()}){
  let current=null,lastRendered=null,networkError=null;
  function route(){
    const id=conversationId(url());
    if(id!==current?.id){
      const prior=lastRendered&&lastRendered.id!==id?lastRendered.ids:[];
      current=id?{id,epoch:crypto.randomUUID(),records:new Map(),bytes:0,prior:new Set(prior),lastNetwork:null,snapshot:null,accepted:0,rejected:0,lastRejection:'none',assembly:'waiting'}:null;
      networkError=null;
    }
    return current;
  }
  function receive(record){
    const c=route(),match=matchRequest(record);
    const reject=reason=>{if(c){c.rejected=Math.min(1e9,c.rejected+1);c.lastRejection=reason;}return false;};
    if(!c||match?.conversationId!==c.id||record.status!==200)return reject('scope');
    if(typeof record.response!=='string')return reject('body');
    const initial=match.kind==='tree'||match.kind==='initial';
    const key=initial?'initial:':match.kind+':'+(match.cursor??'');
    if(match.kind==='history'&&c.records.get('initial:')?.kind==='tree')return reject('scope');
    const old=c.records.get(key);
    if(old?.kind===match.kind&&old.responseText===record.response){c.lastRejection='none';return true;}
    const bytes=new TextEncoder().encode(record.response).byteLength;
    if(bytes>20*1024*1024)return reject('budget');
    let response;
    try{response=JSON.parse(record.response);}catch{return reject('json');}
    try{decodeObservedResponse(match,response);}catch(error){return reject(error?.code==='generating'?'generating':'schema');}
    if(initial&&(old||match.kind==='tree'&&c.records.size)){
      c.records.clear();c.bytes=0;c.epoch=crypto.randomUUID();
    }
    const previous=c.records.get(key);
    if(c.records.size>=128&&!previous||c.bytes-(previous?.bytes??0)+bytes>maxBytes)return reject('budget');
    c.bytes+=bytes-(previous?.bytes??0);
    c.records.set(key,{kind:match.kind,url:record.url,method:record.method,status:200,tabId:0,epoch:c.epoch,response,responseText:record.response,bytes});
    c.accepted=Math.min(1e9,c.accepted+1);c.lastRejection='none';
    return true;
  }
  async function reconcile(){
    const c=route();if(!c)return null;
    const state=read();if(route()!==c)return null;
    const ids=state?.conversationId===c.id&&Array.isArray(state.rows)?state.rows.map(r=>r.id):[];
    const usableDom=ids.length>0&&!ids.some(id=>c.prior.has(id));
    if(usableDom){c.prior.clear();lastRendered={id:c.id,ids};}
    networkError=null;
    if(!c.records.size){c.assembly='waiting';networkError=c.lastRejection==='none'?'Waiting for an observed conversation response':'Observed response rejected: '+c.lastRejection;return null;}
    let candidate,digest;
    try{
      candidate=assembleChatGPT({id:crypto.randomUUID(),exportedAt:now(),conversationId:c.id,tabId:0,epoch:c.epoch,captures:[...c.records.values()]});
      const path=candidate.activePath.map(key=>candidate.messages[key]).filter(isConversationMessage).map(m=>m.providerId);
      if(!path.length||usableDom&&!(ids.length<=path.length&&ids.every((id,i)=>id===path[path.length-ids.length+i])))throw Error('Observed path differs from rendered messages');
      digest=await semanticDigest(candidate);
    }catch(e){c.assembly='assembly-rejected';networkError=String(e.message??e);return null;}
    if(route()!==c)return null;
    if(digest===c.lastNetwork)return null;
    c.assembly='queue-pending';let receipt;
    try{receipt=await enqueue(candidate);}catch(error){c.assembly='queue-rejected';throw error;}
    c.assembly='queued';c.lastNetwork=digest;c.snapshot=candidate;
    return {digest:receipt,coverage:candidate.coverage.activePath,snapshot:candidate};
  }
  const status=()=>{const c=route();return {accepted:c?.accepted??0,rejected:c?.rejected??0,lastRejection:c?.lastRejection??'none',assembly:c?.assembly??'waiting'};};
  return {route,receive,reconcile,status,networkError:()=>networkError,snapshot:()=>route()?.snapshot??null,cursor:()=>{const c=route();return c?historyCursor([...c.records.values()]):undefined;}};
}
