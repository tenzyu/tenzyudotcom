import {eventShape} from './diagnostic-probe.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId=x=>typeof x==='string'&&uuid.test(x);
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const time=x=>typeof x==='number'&&Number.isFinite(x)&&Math.abs(x)<=8640000000?new Date(x*1000).toISOString():null;
const MAX=1024*1024;
export function createStreamReducer(conversationId){
  if(!isId(conversationId))throw Error('Invalid stream scope');
  const messages=new Map(),slots=new Map();let current=-1,confirmed=false,ended=false,invalid=false;
  function bind(value){
    if(value?.conversation_id==null)return true;
    if(value.conversation_id!==conversationId){invalid=true;messages.clear();slots.clear();return false;}
    confirmed=true;return true;
  }
  function install(raw,slot,input=false){
    // Reset the delta context even for non-visible messages. Never retain their text.
    if(!input)slots.set(slot,{id:null,path:null,op:null});
    if(!object(raw)||!isId(raw.id))return;
    const role=raw.author?.role;
    if(raw.metadata?.is_visually_hidden_from_conversation===true||!(role==='assistant'&&raw.channel==='final'&&raw.recipient==='all'||role==='user'&&raw.channel==null&&(raw.recipient==='all'||input&&raw.recipient==null))){messages.delete(raw.id);return;}
    if(!['text','multimodal_text'].includes(raw.content?.content_type)||!Array.isArray(raw.content.parts)||raw.content.parts.length>64)return;
    const parts=raw.content.parts.map(p=>typeof p==='string'?p:null);
    if(parts.reduce((n,p)=>n+(p?.length??0),0)>MAX)return;
    if(!messages.has(raw.id)&&messages.size>=32){invalid=true;return;}
    messages.set(raw.id,{id:raw.id,role,parts,createdAt:time(raw.create_time),parentProviderId:isId(raw.metadata?.parent_id)?raw.metadata.parent_id:null,complete:role==='user'||raw.status==='finished_successfully',
      plain:raw.content.content_type==='text'&&parts.every(p=>p!==null)&&!raw.metadata?.attachments?.length&&!raw.metadata?.content_references?.length&&!raw.metadata?.citations?.length});
    if(!input)slots.get(slot).id=raw.id;
  }
  function patch(slot,path,op,value,depth=0){
    const context=slots.get(slot),m=context&&messages.get(context.id);if(!m||depth>4)return;
    const revoke=()=>{messages.delete(m.id);context.id=null;};
    if(path===''&&op==='patch'&&Array.isArray(value)&&value.length<=512){
      for(const d of value)if(object(d)&&typeof d.p==='string'&&typeof d.o==='string')patch(slot,d.p,d.o,d.v,depth+1);
      return;
    }
    if(/^\/message\/(?:channel|recipient|author|id|metadata\/is_visually_hidden_from_conversation)(?:\/|$)/.test(path)||path==='/message/metadata'||path==='/message'||path==='/message/content/content_type'){revoke();return;}
    const match=/^\/message\/content\/parts\/([0-9]{1,2})$/.exec(path);
    if(match){
      const i=Number(match[1]);
      if(i>=64||i>m.parts.length||typeof value!=='string'||!['append','replace','add'].includes(op)||op==='append'&&typeof m.parts[i]!=='string'){revoke();return;}
      const next=op==='append'?m.parts[i]+value:value;
      if(next.length+m.parts.reduce((n,p,j)=>n+(i===j?0:p?.length??0),0)>MAX){revoke();return;}
      if(op==='add'&&i<m.parts.length)m.parts.splice(i,0,next);else m.parts[i]=next;
      return;
    }
    if(path==='/message/status'&&['replace','add'].includes(op)){m.complete=value==='finished_successfully';return;}
    if(path==='/message/metadata/parent_id'&&['replace','add'].includes(op)){m.parentProviderId=isId(value)?value:null;return;}
    if(path.startsWith('/message/content')){revoke();return;}
    if(/^\/message\/metadata\/(?:attachments|content_references|citations)(?:\/|$)/.test(path))m.plain=false;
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
    const raw=object(value.v?.message)?value.v.message:object(value.message)?value.message:null;
    if(raw){if(!slots.has(current)&&slots.size>=64){invalid=true;return;}install(raw,current);return;}
    if(value.type||value.event||!Object.hasOwn(value,'v'))return;
    const context=slots.get(current);if(!context)return;
    const path=typeof value.p==='string'?value.p:context.path,op=typeof value.o==='string'?value.o:context.op;
    if(path===null||op===null)return;
    context.path=path;context.op=op;patch(current,path,op,value.v);
  }
  function view(){
    const visible=confirmed&&!invalid?[...messages.values()]:[];
    const rows=visible.map(m=>({id:m.id,role:m.role,text:m.parts.filter(p=>typeof p==='string').join('\n').slice(0,16000)})).filter(m=>m.text);
    const completed=ended?visible.filter(m=>m.complete&&m.plain&&m.parts.some(p=>p)).map(m=>({providerId:m.id,role:m.role,createdAt:m.createdAt,parentProviderId:m.parentProviderId,hasVersions:false,parts:m.parts.map(text=>({kind:'markdown',text,language:null,availability:'inline'}))})):[];
    return {conversationId,confirmed,ended,invalid,rows,completed};
  }
  return {accept,view};
}
export async function readConversationStream(response,conversationId,emit,report=()=>{}){
  const reader=response.body?.getReader();if(!reader)return;
  const reducer=createStreamReducer(conversationId),decoder=new TextDecoder('utf-8',{fatal:true}),shapes=new Set();
  let pending='',data=[],size=0,last=0,finished=false,timer=null;
  function publish(force=false){
    if(force&&timer!==null){clearTimeout(timer);timer=null;}
    const now=Date.now(),v=reducer.view();if(!v.confirmed||v.invalid||!force&&!v.rows.length)return;
    if(!force&&now-last<150){
      if(timer===null)timer=setTimeout(()=>{timer=null;publish();},150-(now-last));
      return;
    }
    if(timer!==null){clearTimeout(timer);timer=null;}
    last=now;emit({...v,completed:force?v.completed:[]});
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
    if(!finished){const v=reducer.view();if(v.confirmed&&!v.invalid)emit({...v,ended:true,interrupted:true,completed:[]});}
    report([...shapes]);void reader.cancel().catch(()=>{});
  }
}
