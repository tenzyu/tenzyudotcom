import {state,visibleNodes,acquisitionScroll,generationActive} from './dom.mjs';
import {createOutbox} from './archive-outbox.mjs';
import {createAutoArchive} from './auto-archive.mjs';
import {acquireHistory} from './acquire.mjs';
import {CAPTURE_EVENT} from './page-observer.mjs';

if(!GM_info.isIncognito){
  const endpoint='http://127.0.0.1:17383/v1/snapshots';
  let status='Waiting for conversation',timer,writing=false,dirty=false,pagination=null,interaction=0;
  const outbox=createOutbox({
    get:(key,fallback)=>GM.getValue(key,fallback),set:(key,value)=>GM.setValue(key,value),
    remove:key=>GM.deleteValue(key),keys:()=>GM.listValues(),
    deliver:async body=>{
      const token=await GM.getValue('receiver-token','');
      if(!/^[a-f0-9]{64}$/.test(token))throw new Error('Pair the local archive receiver');
      return new Promise((resolve,reject)=>GM_xmlhttpRequest({
        method:'POST',url:endpoint,anonymous:true,redirect:'error',timeout:20000,
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},data:body,
        onload:r=>{
          if(r.status!==200||r.finalUrl&&r.finalUrl!==endpoint)return reject(new Error('Receiver HTTP '+r.status));
          try{resolve(JSON.parse(r.responseText));}catch{reject(new Error('Invalid archive receipt'));}
        },
        onerror:()=>reject(new Error('Local archive receiver unavailable')),
        ontimeout:()=>reject(new Error('Local archive receiver timed out')),
        onabort:()=>reject(new Error('Local archive request aborted'))
      }));
    }
  });
  const archive=createAutoArchive({url:()=>location.href,read:()=>state(),enqueue:s=>outbox.enqueue(s)});
  const flush=()=>outbox.flush().then(()=>{status='Archive synchronized';},error=>{status=error.message;});
  function schedule(){
    dirty=true;clearTimeout(timer);
    timer=setTimeout(reconcile,900);
  }
  async function reconcile(){
    if(writing)return;
    writing=true;
    try{
      dirty=false;
      if(!archive.route()||!visibleNodes().length)return;
      if(generationActive()){schedule();return;}
      {
        const result=await archive.reconcile();
        if(result){status='Queued '+result.coverage;void flush();}
        const session=archive.route();
        if(!session||pagination===session||interaction||document.visibilityState!=='visible')return;
        let cursor;
        try{cursor=archive.cursor();}catch{return;}
        if(cursor===undefined||cursor===null)return;
        pagination=session;
        const before=interaction;
        const check=()=>{if(archive.route()!==session||interaction!==before||generationActive()||document.visibilityState!=='visible')throw new Error('Pagination interrupted');};
        void acquireHistory({
          session:{historyCursor:()=>archive.cursor(),summary:()=>({inflight:0,omitted:0})},
          check,scroll:direction=>acquisitionScroll(direction),readDom:()=>state(null,true)
        }).then(schedule,error=>{status=error.message;});
      }
    }catch(error){status=String(error.message??error);}
    finally{writing=false;if(dirty)schedule();}
  }
  document.addEventListener(CAPTURE_EVENT,event=>{
    if(typeof event.detail!=='string'||event.detail.length>48*1024*1024)return;
    try{if(archive.receive(JSON.parse(event.detail)))schedule();}catch{}
  });
  try{GM_addElement('script',{textContent:__TRANSCRIPT_PAGE_TAP__})?.remove();}
  catch{status='Network observation unavailable; visible DOM capture only';}
  for(const name of ['pointerdown','keydown','wheel','touchstart'])document.addEventListener(name,event=>{
    if(event.isTrusted)interaction++;
  },{capture:true,passive:true});
  let route=archive.route();
  const observer=new MutationObserver(records=>{
    const next=archive.route();
    if(next!==route){route=next;interaction=0;schedule();return;}
    if(records.some(r=>{
      const node=r.target.nodeType===1?r.target:r.target.parentElement;
      return node?.closest?.('[data-message-id],title')||r.type==='attributes'&&r.attributeName==='data-testid'&&node?.matches('button')||[...r.addedNodes,...r.removedNodes].some(n=>n.nodeType===1&&(
        n.matches('[data-message-id],[data-testid="stop-button"]')||n.querySelector('[data-message-id],[data-testid="stop-button"]')));
    }))schedule();
  });
  observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['data-message-id','data-message-author-role','data-testid']});
  window.addEventListener('popstate',schedule);
  window.addEventListener('pageshow',schedule);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){schedule();void flush();}});
  GM_registerMenuCommand('Pair local transcript archive',async()=>{
    const token=prompt('Local receiver token (64 hexadecimal characters)');
    if(token===null)return;
    if(!/^[a-f0-9]{64}$/.test(token.trim()))return alert('Invalid receiver token');
    await GM.setValue('receiver-token',token.trim());await flush();schedule();
  });
  GM_registerMenuCommand('Transcript archive status',async()=>alert(status+'\nPending snapshots: '+await outbox.count()));
  GM_registerMenuCommand('Retry pending snapshots',()=>{void flush();schedule();});
  setInterval(()=>{void flush();},30000);
  schedule();void flush();
}
