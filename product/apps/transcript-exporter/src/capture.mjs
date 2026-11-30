import {assembleChatGPT,matchRequest} from '../../../packages/transcript-core/src/chatgpt.mjs';
import {validateSnapshot,isConversationMessage} from '../../../packages/transcript-core/src/index.mjs';

export const origin='https://chatgpt.com';
export const conversationId=url=>{
  try{
    const u=new URL(url);
    if(u.origin!==origin)return null;
    return /^(?:\/g\/[A-Za-z0-9_-]+)?\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/.exec(u.pathname)?.[1]??null;
  }catch{return null;}
};
const MAX_TOTAL=32*1024*1024,MAX_RESPONSE=20*1024*1024,MAX_REQUESTS=128;
export function createSession({tabId,id,epoch=crypto.randomUUID(),onChange=()=>{}}){
  let phase='observing',retained=0,buffered=0,omitted=0,lastFailure=null;
  function omit(reason){omitted++;lastFailure=reason;}
  const captures=[],requests=new Map();
  function abandon(request){
    if(!requests.delete(request.key))return;
    buffered-=request.size;
    request.chunks.length=0;
    if(!request.ended)try{request.filter.disconnect();}catch{}
    onChange();
  }
  function tap(details,open){
    if(phase!=='observing'||details.tabId!==tabId||details.frameId!==0||
      matchRequest(details)?.conversationId!==id)return false;
    for(const url of [details.originUrl,details.documentUrl]){
      if(url&&(!url.startsWith(origin+'/')))return false;
    }
    if(requests.size>=4||captures.length>=MAX_REQUESTS||retained>=MAX_TOTAL){
      omit('capture-budget');onChange();return false;
    }
    let filter;
    try{filter=open(details.requestId);}catch{omit('filter-open');onChange();return false;}
    const request={key:details.requestId,filter,size:0,chunks:[],status:null,ended:false,details};
    requests.set(request.key,request);
    filter.ondata=event=>{
      if(!requests.has(request.key))return;
      try{filter.write(event.data);}catch{omit('filter-write');abandon(request);return;}
      const bytes=new Uint8Array(event.data);
      if(request.size+bytes.length>MAX_RESPONSE||retained+buffered+bytes.length>MAX_TOTAL){
        omit('byte-limit');abandon(request);return;
      }
      try{request.chunks.push(bytes.slice());request.size+=bytes.length;buffered+=bytes.length;}
      catch{omit('buffer-allocation');abandon(request);}
    };
    filter.onstop=()=>{
      if(!requests.has(request.key))return;
      try{filter.close();}catch{omit('filter-close');abandon(request);return;}
      request.ended=true;
      finalize(request);
    };
    filter.onerror=()=>{if(requests.has(request.key)){omit('filter-error');abandon(request);}};
    onChange();
    return true;
  }
  // Firefox can deliver HTTP status and stream completion in either order.
  function finalize(request){
    if(!request.ended||request.status===null||!requests.delete(request.key))return;
    buffered-=request.size;
    try{
      if(phase!=='observing'||request.status!==200){omit('response-status');return;}
      const decoder=new TextDecoder('utf-8',{fatal:true});
      const response=JSON.parse(request.chunks.map(chunk=>decoder.decode(chunk,{stream:true})).join('')+decoder.decode());
      retained+=request.size;
      captures.push({url:request.details.url,method:request.details.method,status:200,tabId,epoch,response});
    }catch{omit('decode');}
    finally{request.chunks.length=0;onChange();}
  }
  function status(key,code){
    const request=requests.get(key);
    if(request){
      request.status=code;
      if(code!==200){omit('http-status:'+code);abandon(request);}
      else finalize(request);
    }
  }
  function error(key){const request=requests.get(key);if(request){omit('network-error');abandon(request);}}
  function snapshot(rows,metadata){
    if(phase!=='observing'||requests.size||!captures.length)throw new Error('Observation is not ready');
    if(omitted)throw new Error('Some responses could not be captured. Restart observation or export visible messages.');
    const s=assembleChatGPT({...metadata,conversationId:id,tabId,epoch,captures});
    const ids=s.activePath.map(key=>s.messages[key]).filter(isConversationMessage).map(m=>m.providerId),visible=rows.map(row=>row.id);
    if(!visible.length||visible.length>ids.length||visible.some((value,i)=>value!==ids[ids.length-visible.length+i]))
      throw new Error('Observed path differs from visible messages. Refresh or use visible export.');
    return s;
  }
  function stop(){
    phase='stopped';
    for(const request of requests.values())abandon(request);
    captures.length=0;retained=0;onChange();
  }
  return {tabId,id,tap,status,error,historyCursor:()=>historyCursor(captures),snapshot,stop,summary:()=>({phase,captures:captures.length,inflight:requests.size,omitted,lastFailure})};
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

export function historyCursor(captures){
  const pages=new Map();
  for(const capture of captures){
    const request=matchRequest(capture);
    if(request.kind!=='revision')pages.set(request.cursor,capture.response.page_info);
  }
  if(!pages.has(null))return undefined;
  let cursor=null;
  const seen=new Set();
  while(pages.has(cursor)){
    if(seen.has(cursor))throw new Error('History cursor cycle');
    seen.add(cursor);
    const info=pages.get(cursor);
    if(typeof info?.has_previous_page!=='boolean')throw new Error('Invalid history page');
    if(!info.has_previous_page)return null;
    if(typeof info.start_cursor!=='string'||!info.start_cursor)throw new Error('Missing history cursor');
    cursor=info.start_cursor;
  }
  return cursor;
}
