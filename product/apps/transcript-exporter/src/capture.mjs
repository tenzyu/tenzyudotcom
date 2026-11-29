import {assembleChatGPT,matchRequest} from '../../../packages/transcript-core/src/chatgpt.mjs';
import {validateSnapshot} from '../../../packages/transcript-core/src/index.mjs';

export const origin='https://chatgpt.com';
export const conversationId=url=>{
  try{
    const u=new URL(url);
    if(u.origin!==origin)return null;
    return /^\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/.exec(u.pathname)?.[1]??null;
  }catch{return null;}
};
const MAX_TOTAL=32*1024*1024,MAX_RESPONSE=20*1024*1024,MAX_REQUESTS=128;
export function createSession({tabId,id,epoch=crypto.randomUUID(),onChange=()=>{}}){
  let phase='observing',retained=0,buffered=0,omitted=0;
  const captures=[],requests=new Map();
  function abandon(request){
    if(!requests.delete(request.key))return;
    buffered-=request.size;
    request.chunks.length=0;
    try{request.filter.disconnect();}catch{}
    onChange();
  }
  function tap(details,open){
    if(phase!=='observing'||details.tabId!==tabId||details.frameId!==0||
      matchRequest(details)?.conversationId!==id)return false;
    for(const url of [details.originUrl,details.documentUrl]){
      if(url&&(!url.startsWith(origin+'/')))return false;
    }
    if(requests.size>=4||captures.length>=MAX_REQUESTS||retained>=MAX_TOTAL){
      omitted++;onChange();return false;
    }
    let filter;
    try{filter=open(details.requestId);}catch{omitted++;onChange();return false;}
    const request={key:details.requestId,filter,size:0,chunks:[],status:null};
    requests.set(request.key,request);
    filter.ondata=event=>{
      try{filter.write(event.data);}catch{omitted++;abandon(request);return;}
      if(!requests.has(request.key))return;
      const bytes=new Uint8Array(event.data);
      if(request.size+bytes.length>MAX_RESPONSE||retained+buffered+bytes.length>MAX_TOTAL){
        omitted++;abandon(request);return;
      }
      try{request.chunks.push(bytes.slice());request.size+=bytes.length;buffered+=bytes.length;}
      catch{omitted++;abandon(request);}
    };
    filter.onstop=()=>{
      if(!requests.delete(request.key))return;
      buffered-=request.size;
      try{
        filter.close();
        if(phase!=='observing'||request.status!==200){omitted++;return;}
        const decoder=new TextDecoder('utf-8',{fatal:true});
        const response=request.chunks.map(chunk=>decoder.decode(chunk,{stream:true})).join('')+decoder.decode();
        retained+=request.size;
        captures.push({url:details.url,method:details.method,status:200,tabId,epoch,response});
      }catch{omitted++;try{filter.disconnect();}catch{}}
      finally{request.chunks.length=0;onChange();}
    };
    filter.onerror=()=>{omitted++;abandon(request);};
    onChange();
    return true;
  }
  function status(key,code){
    const request=requests.get(key);
    if(request){request.status=code;if(code!==200){omitted++;abandon(request);}}
  }
  function error(key){const request=requests.get(key);if(request){omitted++;abandon(request);}}
  function snapshot(rows,metadata){
    if(phase!=='observing'||requests.size||!captures.length)throw new Error('Observation is not ready');
    if(omitted)throw new Error('Some responses could not be captured. Restart observation or export visible messages.');
    const s=assembleChatGPT({...metadata,conversationId:id,tabId,epoch,captures});
    const ids=s.activePath.map(key=>s.messages[key].providerId),visible=rows.map(row=>row.id);
    if(!visible.length||visible.length>ids.length||visible.some((value,i)=>value!==ids[ids.length-visible.length+i]))
      throw new Error('Observed path differs from visible messages. Refresh or use visible export.');
    return s;
  }
  function stop(){
    phase='stopped';
    for(const request of requests.values())abandon(request);
    captures.length=0;retained=0;onChange();
  }
  return {tabId,id,tap,status,error,snapshot,stop,summary:()=>({phase,captures:captures.length,inflight:requests.size,omitted})};
}
export function visibleSnapshot({id,conversationId,title,rows,exportedAt}){
  if(!Array.isArray(rows)||!rows.length)throw new Error('No visible messages');
  const messages={},activePath=[],seen=new Set();
  for(const row of rows){
    if(typeof row.id!=='string'||!row.id||seen.has(row.id)||!['user','assistant'].includes(row.role)||!Array.isArray(row.parts))
      throw new Error('Invalid or duplicate visible message');
    seen.add(row.id);
    const key='m'+activePath.length;activePath.push(key);
    messages[key]={providerId:row.id,role:row.role,createdAt:null,parentProviderId:null,hasVersions:false,parts:row.parts};
  }
  return validateSnapshot({schemaVersion:1,id,source:{provider:'chatgpt',conversationId},title,createdAt:null,updatedAt:null,
    exportedAt,capture:{method:'visible-dom',freshness:'unverified',rawRecordCount:rows.length},
    coverage:{activePath:'partial',revisions:'not-loaded',assets:'unavailable'},messages,activePath,revisions:[]});
}
