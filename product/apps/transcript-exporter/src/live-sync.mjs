import {visibleNodes,generationActive} from './dom.mjs';
import {conversationId} from './capture.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function liveFrame(session,sequence,snapshot=null,stream=null,renderedTail=null){
  const id=conversationId(location.href);if(!id)return null;
  const rows=[],seen=new Set();
  for(const node of visibleNodes().slice(-12)){
    const id=node.dataset.messageId;if(!uuid.test(id)||seen.has(id))continue;seen.add(id);
    const clone=node.cloneNode(true);
    clone.querySelectorAll('button,script,style,iframe,object,embed,[hidden],[aria-hidden="true"],[data-testid="thinking"],[data-testid="thoughts"]').forEach(n=>n.remove());
    const text=(clone.textContent??'').trim();
    rows.push({id,role:node.dataset.messageAuthorRole,text:text.slice(0,16000)});
  }
  // Transport and capture availability are independent.
  let source=rows.length?'rendered-preview':'waiting';
  if(!rows.length&&snapshot?.source.conversationId===id){
    source='observed-network';
    for(const key of snapshot.activePath.slice(-48)){
      const m=snapshot.messages[key];
      if(!m||!uuid.test(m.providerId)||!['user','assistant'].includes(m.role)||seen.has(m.providerId))continue;
      const text=m.parts.filter(p=>['markdown','code','writing-block'].includes(p.kind)&&p.availability==='inline').map(p=>p.text).join('\n');
      if(!text)continue;
      seen.add(m.providerId);rows.push({id:m.providerId,role:m.role,text:text.slice(0,16000)});
    }
    if(rows.length>12)rows.splice(0,rows.length-12);
  }
  if(stream?.conversationId===id&&stream.rows?.length){rows.splice(0,rows.length,...stream.rows.slice(-12).map(r=>({...r})));source='observed-stream';}
  const frame={session,sequence,conversationId:id,title:document.title.slice(0,512),generating:source==='observed-stream'?!stream.ended:source==='rendered-preview'&&generationActive(),source,rows};
  const encoder=new TextEncoder();
  while(rows.length>1&&encoder.encode(JSON.stringify(frame)).length>60*1024)rows.shift();
  while(rows.length&&encoder.encode(JSON.stringify(frame)).length>60*1024)rows[0].text=rows[0].text.slice(0,Math.floor(rows[0].text.length/2));
  if(renderedTail)frame.renderedTail=renderedTail;
  return frame;
}
export function createLivePublisher({request,getToken,read=liveFrame,now=Date.now,status=()=>{}}){
  const session=crypto.randomUUID();let sequence=0,last='',sentAt=0,busy=false;
  return async function publish(){
    if(busy)return;
    let frame;try{frame=read(session,++sequence);}catch(e){status('Capture error: '+String(e.message??e));return;}
    if(!frame){status('No supported conversation route');return;}
    const {sequence:_,...content}=frame,key=JSON.stringify(content);
    if(key===last&&now()-sentAt<15000)return;
    busy=true;
    try{
      const token=await getToken();if(!/^[a-f0-9]{64}$/.test(token)){status('Receiver not paired');return;}
      const receipt=await new Promise((resolve,reject)=>request({method:'POST',url:'http://127.0.0.1:17383/v1/live',anonymous:true,redirect:'error',timeout:5000,
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},data:JSON.stringify(frame),
        onload:r=>r.status===200&&(!r.finalUrl||r.finalUrl==='http://127.0.0.1:17383/v1/live')?resolve(r.responseText):reject(Error('Live sync HTTP '+r.status)),
        onerror:()=>reject(Error('Live sync offline')),ontimeout:()=>reject(Error('Live sync timed out')),onabort:()=>reject(Error('Live sync aborted'))}));
      let durable;try{durable=JSON.parse(receipt??'{}').renderedObservation;}catch{}
      last=key;sentAt=now();status('Connected · '+(frame.renderedTail?'rendered text + ':'')+(frame.source==='observed-stream'?'observed stream':frame.source==='rendered-preview'?'rendered preview':frame.source==='observed-network'?'observed network; live DOM unavailable':'waiting for observed content')+(frame.renderedTail?(durable?.saved?' · rendered observation saved'+(durable.format==='presentation-v1'?' (structured)':' (text only)'):durable?' · rendered observation not saved: '+durable.reason:' · durability unconfirmed'):''));
    }catch(e){status(String(e.message??e));}finally{busy=false;}
  };
}
