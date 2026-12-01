import {matchRequest} from '../../../packages/transcript-core/src/chatgpt.mjs';
import {conversationId} from './capture.mjs';
import {routeShape,streamShape} from './diagnostic-probe.mjs';
import {readConversationStream} from './stream-acquisition.mjs';

export const CAPTURE_EVENT='tenzyu:transcript-response:v1';
export const STREAM_EVENT='tenzyu:transcript-stream:v1';
export const READY_EVENT='tenzyu:transcript-tap-ready:v1';
const MAX=20*1024*1024;
async function boundedText(response){
  const reader=response.body?.getReader();
  if(!reader)return null;
  const decoder=new TextDecoder('utf-8',{fatal:true});
  const chunks=[];
  let size=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)return chunks.join('')+decoder.decode();
      size+=value.byteLength;
      if(size>MAX)return null;
      chunks.push(decoder.decode(value,{stream:true}));
    }
  }finally{
    // A tee branch can wait for the other consumer; never wait on cancel.
    void reader.cancel().catch(()=>{});
  }
}
export function observeFetch(page,emit,{observeStream,emitStream}={}){
  const original=page.fetch;
  let inflight=0,streamInFlight=0;
  function observed(...args){
    const result=Reflect.apply(original,this,args);
    try{
      const input=args[0],init=args[1];
      const url=new URL(typeof input==='string'||input instanceof URL?input:input.url,page.location.href).href;
      const method=String(init?.method??input?.method??'GET').toUpperCase();
      const match=matchRequest({url,method});
      if(!match){
        if((observeStream||emitStream)&&method==='POST'&&new URL(url).origin===new URL(page.location.href).origin&&new URL(url).pathname==='/backend-api/f/conversation' ){
          const scope=conversationId(page.location.href);
          void result.then(async response=>{
            if(streamInFlight>=4||response.status!==200||response.redirected||response.url!==url||!/^text\/event-stream(?:;|$)/i.test(response.headers.get('content-type')??''))return;
            streamInFlight++;
            try{
            const route=routeShape(url);
            const report=shapes=>observeStream?.({route,method,format:'SSE',shapes});report([]);
            if(emitStream&&scope&&new URL(url).pathname==='/backend-api/f/conversation')await readConversationStream(response.clone(),scope,frame=>{if(conversationId(page.location.href)===scope)emitStream(frame);},report);
            else report(await streamShape(response.clone()));
            }finally{streamInFlight--;}
          }).catch(()=>{});
        }
        return result;
      }
      if(inflight>=4)return result;
      inflight++;
      void result.then(async response=>{
        if(response.status!==200||response.redirected||response.url!==url||
           conversationId(page.location.href)!==match.conversationId)return;
        const body=await boundedText(response.clone());
        if(body!==null&&conversationId(page.location.href)===match.conversationId)
          emit({url,method,status:200,response:body});
      }).catch(()=>{}).finally(()=>{inflight--;});
    }catch{}
    return result;
  }
  page.fetch=observed;
  return ()=>{if(page.fetch===observed)page.fetch=original;};
}
