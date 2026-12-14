import {classifyRequest} from '../../../packages/transcript-core/src/chatgpt.mjs';
import {conversationId} from './capture.mjs';
import {routeShape,streamShape,createNetworkProbe} from './diagnostic-probe.mjs';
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
// Transport adapters only extract the original request/response metadata.
// The same admission path handles known GETs, irrespective of transport.
export function observeNetwork(page,emit,{observeStream,emitStream}={}){
  const originalFetch=page.fetch,xhr=page.XMLHttpRequest?.prototype;
  const originalOpen=xhr?.open,originalSend=xhr?.send,requests=new WeakMap();
  const probe=createNetworkProbe(page);
  let inflight=0,streamInFlight=0;
  function describe(input,method,transport){
    try{
      const url=new URL(input,page.location.href);
      if(url.origin!==new URL(page.location.href).origin||url.username||url.password)return null;
      const request={url:url.href,method,transport};
      const {match,reason}=classifyRequest(request);
      const stream=method==='POST'&&url.pathname==='/backend-api/f/conversation'&&(observeStream||emitStream);
      return {...request,match,reason,stream:!!stream,scope:conversationId(page.location.href)};
    }catch{return null;}
  }
  function begin(request){
    if(!request)return;
    probe.note(request,request.transport==='fetch'?'fetch-seen':'xhr-seen');
    if(request.match||request.stream)probe.note(request,'admitted');
    else probe.note(request,request.reason==='query'?'query-rejected':request.reason==='method'?'method-rejected':'endpoint-rejected');
  }
  function mime(request,contentType){
    if(/^application\/(?:json|[^;]+\+json)(?:;|$)/i.test(contentType))probe.note(request,'json-response');
    if(/^text\/event-stream(?:;|$)/i.test(contentType))probe.note(request,'sse-response');
  }
  async function admit(request,{status,url,redirected=false,contentType='',read,readStream}){
    mime(request,contentType);
    // Unknown endpoints never have their bodies inspected or cloned.
    if(!request.match&&!request.stream)return;
    if(status!==200||redirected||url!==request.url){probe.note(request,'response-rejected');return;}
    if(request.match){
      const scope=request.match.conversationId;
      if(conversationId(page.location.href)!==scope){probe.note(request,'scope-rejected');return;}
      if(inflight>=4){probe.note(request,'budget-rejected');return;}
      inflight++;
      try{
        const body=await read();
        if(body===null){probe.note(request,'body-rejected');return;}
        if(conversationId(page.location.href)!==scope){probe.note(request,'scope-rejected');return;}
        emit({url:request.url,method:request.method,status:200,response:body});
        probe.note(request,'captured');
      }catch{probe.note(request,'body-rejected');}
      finally{inflight--;}
      return;
    }
    if(!/^text\/event-stream(?:;|$)/i.test(contentType)){probe.note(request,'response-rejected');return;}
    if(!readStream){probe.note(request,'stream-unsupported');return;}
    if(streamInFlight>=4){probe.note(request,'budget-rejected');return;}
    streamInFlight++;
    try{
      const route=routeShape(request.url),report=shapes=>observeStream?.({route,method:request.method,format:'SSE',shapes});
      probe.note(request,'stream-observed');report([]);
      if(emitStream&&request.scope)await readConversationStream(readStream(),request.scope,frame=>{if(conversationId(page.location.href)===request.scope)emitStream(frame);},report);
      else report(await streamShape(readStream()));
    }catch{probe.note(request,'stream-failed');}
    finally{streamInFlight--;}
  }
  function observedFetch(...args){
    // Preserve the original promise/response and synchronous exception.
    const result=Reflect.apply(originalFetch,this,args);
    let request;
    try{
      const input=args[0],init=args[1];
      request=describe(typeof input==='string'||input instanceof URL?input:input.url,
        String(init?.method??input?.method??'GET').toUpperCase(),'fetch');
      if(request){
        begin(request);
        void result.then(response=>admit(request,{status:response.status,url:response.url,redirected:response.redirected,
          contentType:response.headers.get('content-type')??'',read:()=>boundedText(response.clone()),readStream:()=>response.clone()}))
          .catch(()=>probe.note(request,'transport-rejected'));
      }
    }catch{}
    return result;
  }
  function observedOpen(method,input,...rest){
    const result=Reflect.apply(originalOpen,this,[method,input,...rest]);
    requests.delete(this);
    try{
      if(typeof input==='string'||input instanceof URL){
        const request=describe(input,String(method).toUpperCase(),'xhr');
        if(request)requests.set(this,request);
      }
    }catch{}
    return result;
  }
  function observedSend(...args){
    const request=requests.get(this);
    if(!request)return Reflect.apply(originalSend,this,args);
    begin(request);
    const complete=()=>{
      if(requests.get(this)!==request)return;
      try{
        // Only admitted GETs can invoke read(), and only after loadend.
        // XHR JSON responses are ordinary parsed response data.
        const read=()=>{
          let body;
          if(this.responseType===''||this.responseType==='text')body=this.responseText;
          else if(this.responseType==='json')body=JSON.stringify(this.response);
          else return null;
          return typeof body==='string'&&new TextEncoder().encode(body).byteLength<=MAX?body:null;
        };
        void admit(request,{status:this.status,url:this.responseURL,
          contentType:this.getResponseHeader('content-type')??'',read}).catch(()=>probe.note(request,'transport-rejected'));
      }catch{probe.note(request,'transport-rejected');}
    };
    this.addEventListener('loadend',complete,{once:true});
    try{return Reflect.apply(originalSend,this,args);}
    catch(error){this.removeEventListener('loadend',complete);probe.note(request,'transport-rejected');throw error;}
  }
  try{if(typeof originalFetch==='function')page.fetch=observedFetch;}catch{}
  try{if(xhr&&typeof originalOpen==='function'&&typeof originalSend==='function'){xhr.open=observedOpen;xhr.send=observedSend;}}catch{}
  const restore=()=>{
    if(page.fetch===observedFetch)page.fetch=originalFetch;
    if(xhr?.open===observedOpen)xhr.open=originalOpen;
    if(xhr?.send===observedSend)xhr.send=originalSend;
  };
  restore.report=()=>probe.report({fetchHook:page.fetch===observedFetch,xhrHook:!!xhr&&xhr.open===observedOpen&&xhr.send===observedSend});
  return restore;
}
