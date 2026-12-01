import {eventShape} from './diagnostic-probe.mjs';
import {visibleMessage} from '../../../packages/transcript-core/src/chatgpt.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId=x=>typeof x==='string'&&uuid.test(x);
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const MAX=1024*1024;
const allowedText=new Set(['text','multimodal_text']);
function publicText(raw){
  return raw.metadata?.is_visually_hidden_from_conversation!==true&&
    (raw.author?.role==='user'&&raw.channel==null&&raw.recipient==='all'||
     raw.author?.role==='assistant'&&['final','commentary'].includes(raw.channel)&&raw.recipient==='all')&&allowedText.has(raw.content?.content_type);
}
function selectedMetadata(meta){
  const result={};
  if(!object(meta))return result;
  for(const k of ['parent_id','is_visually_hidden_from_conversation','has_versions'])if(Object.hasOwn(meta,k))result[k]=meta[k];
  if(Array.isArray(meta.attachments))result.attachments=meta.attachments.slice(0,64).filter(object).map(a=>({id:a.id,name:a.name,mime_type:a.mime_type,size:a.size}));
  if(Array.isArray(meta.content_references))result.content_references=meta.content_references.slice(0,64).filter(r=>r?.type!=='hidden').map(r=>r?.type==='client_defined_widget'&&['code_block','writing_block'].includes(r.category)?{type:r.type,category:r.category,data:{content:r.data?.content,language:r.data?.language}}:{type:'unsupported'});
  if(Array.isArray(meta.citations)&&meta.citations.length)result.citations=[{}];
  return result;
}
function project(raw){
  if(!publicText(raw))return null;
  const m=visibleMessage(raw);
  if(!m||JSON.stringify(m).length>MAX||!m.parts.length)return null;
  // A stream is not evidence for revision graph completeness.
  return {...m,hasVersions:false};
}
export function createStreamReducer(conversationId){
  if(!isId(conversationId))throw Error('Invalid stream scope');
  const messages=new Map(),slots=new Map();let current=-1,confirmed=false,ended=false,invalid=false;
  const stats={seeds:0,visible:0,rejected:0,unknownDelta:0,completed:0};
  function bind(value){
    if(value?.conversation_id==null)return true;
    if(value.conversation_id!==conversationId){invalid=true;messages.clear();slots.clear();return false;}
    confirmed=true;return true;
  }
  function install(raw,slot,input=false){
    if(!input)slots.set(slot,{id:null,path:null,op:null});
    if(!object(raw)||!isId(raw.id))return;
    stats.seeds++;
    const role=raw.author?.role;
    // Do not collect private channels even temporarily. A later public seed
    // is independent; a visibility patch alone does not authorize old text.
    const candidate=input&&role==='user'&&raw.recipient==null?{...raw,recipient:'all'}:raw;
    if(!publicText(candidate)||!Array.isArray(raw.content.parts)||raw.content.parts.length>64){messages.delete(raw.id);stats.rejected++;return;}
    const parts=raw.content.parts.map(p=>typeof p==='string'?p:p?.content_type==='image_asset_pointer'?{content_type:'image_asset_pointer'}:{});
    const state={id:raw.id,author:{role},channel:raw.channel,recipient:candidate.recipient,content:{content_type:raw.content.content_type,parts},create_time:raw.create_time,metadata:selectedMetadata(raw.metadata),status:raw.status};
    if(!project(state)||!messages.has(raw.id)&&messages.size>=32){stats.rejected++;return;}
    messages.set(raw.id,state);stats.visible++;
    if(!input)slots.get(slot).id=raw.id;
  }
  function patch(slot,path,op,value,depth=0){
    const context=slots.get(slot),m=context&&messages.get(context.id);if(!m||depth>4)return;
    const revoke=()=>{messages.delete(m.id);context.id=null;stats.rejected++;};
    if(path===''&&op==='patch'&&Array.isArray(value)&&value.length<=512){
      for(const d of value)if(object(d)&&typeof d.p==='string'&&typeof d.o==='string')patch(slot,d.p,d.o,d.v,depth+1);
      return;
    }
    if(/^\/message\/(?:channel|recipient|author|id|metadata\/is_visually_hidden_from_conversation)(?:\/|$)/.test(path)){
      const prior=path==='/message/channel'?m.channel:path==='/message/recipient'?m.recipient:path==='/message/id'?m.id:path==='/message/author/role'?m.author.role:undefined;
      if(value===prior&&op==='replace')return;
      if(path==='/message/metadata/is_visually_hidden_from_conversation'&&value===false){m.metadata.is_visually_hidden_from_conversation=false;return;}
      revoke();return;
    }
    if(path==='/message'&&['replace','add'].includes(op)){install(value,slot);return;}
    if(path==='/message/metadata'&&['replace','add'].includes(op)){m.metadata=selectedMetadata(value);if(!publicText(m))revoke();return;}
    if(path==='/message/content'&&['replace','add'].includes(op)&&object(value)&&allowedText.has(value.content_type)&&Array.isArray(value.parts)&&value.parts.length<=64){
      m.content={content_type:value.content_type,parts:value.parts.map(p=>typeof p==='string'?p:p?.content_type==='image_asset_pointer'?{content_type:'image_asset_pointer'}:{})};
      if(!project(m))revoke();return;
    }
    if(path==='/message/content/content_type'&&allowedText.has(value)&&['add','replace'].includes(op)){m.content.content_type=value;return;}
    if(path==='/message/content/parts'&&Array.isArray(value)&&value.length<=64&&['add','replace'].includes(op)){
      m.content.parts=value.map(p=>typeof p==='string'?p:p?.content_type==='image_asset_pointer'?{content_type:'image_asset_pointer'}:{});
      if(!project(m))revoke();return;
    }
    const match=/^\/message\/content\/parts\/([0-9]{1,2})$/.exec(path);
    if(match){
      const i=Number(match[1]),parts=m.content.parts;
      if(i>=64||i>parts.length||typeof value!=='string'||!['append','replace','add'].includes(op)||op==='append'&&typeof parts[i]!=='string'){revoke();return;}
      const next=op==='append'?parts[i]+value:value;
      if(next.length+parts.reduce((n,p,j)=>n+(i===j||typeof p!=='string'?0:p.length),0)>MAX){revoke();return;}
      if(op==='add'&&i<parts.length)parts.splice(i,0,next);else parts[i]=next;
      return;
    }
    if(path==='/message/status'&&['replace','add'].includes(op)){m.status=value;return;}
    if(path==='/message/metadata/parent_id'&&['replace','add'].includes(op)){m.metadata.parent_id=isId(value)?value:null;return;}
    if(/^\/message\/metadata\/(?:attachments|content_references|citations)$/.test(path)&&['add','replace'].includes(op)){
      const key=path.split('/').at(-1);Object.assign(m.metadata,selectedMetadata({[key]:value}));return;
    }
    if(path.startsWith('/message/content')||/^\/message\/metadata\/(?:attachments|content_references|citations)\//.test(path)){
      // Unknown changes affecting public content may invalidate completeness.
      stats.unknownDelta++;revoke();
    }
  }
  function accept(value){
    if(ended||invalid)return;
    if(value==='[DONE]'){ended=true;return;}
    if(!object(value)||!bind(value)||object(value.v)&&!bind(value.v))return;
    if(value.type==='input_message'&&object(value.input_message)){install(value.input_message,current,true);return;}
    if(Object.hasOwn(value,'c')){
      if(!Number.isSafeInteger(value.c)||value.c<0||value.c>100000){current=-1;slots.delete(-1);return;}
      current=value.c;
    }
    const raw=object(value.v?.message)?value.v.message:object(value.message)?value.message:object(value.v)&&isId(value.v.id)&&object(value.v.author)?value.v:null;
    if(raw){if(!slots.has(current)&&slots.size>=64){invalid=true;return;}install(raw,current);return;}
    if(value.type||value.event||!Object.hasOwn(value,'v'))return;
    const context=slots.get(current);if(!context)return;
    const path=typeof value.p==='string'?value.p:context.path,op=typeof value.o==='string'?value.o:context.op;
    if(path===null||op===null){stats.unknownDelta++;return;}
    context.path=path;context.op=op;patch(current,path,op,value.v);
  }
  function view(){
    const visible=confirmed&&!invalid?[...messages.values()]:[];
    const rows=visible.filter(m=>m.channel!=='commentary').map(m=>({id:m.id,role:m.author.role,text:m.content.parts.filter(p=>typeof p==='string').join('\n').slice(0,16000)})).filter(m=>m.text);
    const completed=visible.filter(m=>m.author.role==='user'||m.status==='finished_successfully').map(project).filter(Boolean).filter(m=>m.parts.some(p=>p.kind!=='markdown'||p.text));
    stats.completed=completed.length;
    return {conversationId,confirmed,ended,invalid,rows,completed,stats:{...stats}};
  }
  return {accept,view};
}
export async function readConversationStream(response,conversationId,emit,report=()=>{}){
  const reader=response.body?.getReader();if(!reader)return;
  const reducer=createStreamReducer(conversationId),decoder=new TextDecoder('utf-8',{fatal:true}),shapes=new Set();
  let pending='',data=[],size=0,last=0,finished=false,timer=null,lastCommit='';
  function publish(force=false){
    if(force&&timer!==null){clearTimeout(timer);timer=null;}
    const now=Date.now(),v=reducer.view();
    if(!v.confirmed||v.invalid||!force&&!v.rows.length&&!v.completed.length)return;
    // Commit explicit message completion immediately, independent of transport EOF.
    const commit=JSON.stringify(v.completed),changed=commit!==lastCommit&&v.completed.length>0;
    if(!force&&!changed&&now-last<150){
      if(timer===null)timer=setTimeout(()=>{timer=null;publish();},150-(now-last));
      return;
    }
    if(timer!==null){clearTimeout(timer);timer=null;}
    last=now;if(changed)lastCommit=commit;
    emit({...v,completed:changed?v.completed:[]});
  }
  function line(raw){
    const s=raw.endsWith('\r')?raw.slice(0,-1):raw;
    if(s===''){
      if(!data.length)return;
      const value=data.join('\n');data=[];let parsed;
      if(value==='[DONE]')parsed=value;else try{parsed=JSON.parse(value);}catch{return;}
      const keys=eventShape(parsed);if(shapes.size<12){if(keys.length)shapes.add(keys.join(','));else if(parsed==='[DONE]')shapes.add(parsed);}
      reducer.accept(parsed);if(parsed==='[DONE]'){finished=true;publish(true);}else publish();
    }else if(s.startsWith('data:'))data.push(s.slice(5).replace(/^ /,''));
    if(data.length>1024)throw Error('Stream event line budget exceeded');
  }
  try{
    for(;;){
      const {value,done}=await reader.read();if(done||finished)break;
      size+=value.byteLength;if(size>32*1024*1024)throw Error('Stream byte budget exceeded');
      pending+=decoder.decode(value,{stream:true});
      let end;while((end=pending.indexOf('\n'))>=0){line(pending.slice(0,end));pending=pending.slice(end+1);if(finished)break;}
      if(pending.length>2*1024*1024||data.reduce((n,s)=>n+s.length,0)>2*1024*1024)throw Error('Stream event budget exceeded');
    }
    if(!finished){pending+=decoder.decode();if(pending)line(pending);line('');}
  }finally{
    if(timer!==null)clearTimeout(timer);
    if(!finished){publish(true);const v=reducer.view();if(v.confirmed&&!v.invalid)emit({...v,ended:true,interrupted:true,completed:[]});}
    report([...shapes]);void reader.cancel().catch(()=>{});
  }
}
