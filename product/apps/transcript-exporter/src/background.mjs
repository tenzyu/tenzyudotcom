import {conversationId,createSession,visibleSnapshot,origin} from './capture.mjs';
import {semanticDigest} from '../../../packages/transcript-core/src/index.mjs';
import {snapshotHtml} from './html.mjs';
import {acquireHistory} from './acquire.mjs';

let active=null,timer,acquiring=false;
const host='com.tenzyudotcom.transcript_exporter';
const spec={urls:[origin+'/backend-api/conversations/*'],types:['xmlhttprequest']};
function stop(){
  const session=active;active=null;clearTimeout(timer);session?.stop();
}
browser.webRequest.onBeforeRequest.addListener(d=>{active?.tap(d,id=>browser.webRequest.filterResponseData(id));},spec,['blocking']);
browser.webRequest.onHeadersReceived.addListener(d=>active?.status(d.requestId,d.statusCode),spec);
browser.webRequest.onCompleted.addListener(d=>active?.status(d.requestId,d.statusCode),spec);
browser.webRequest.onErrorOccurred.addListener(d=>active?.error(d.requestId),spec);
browser.tabs.onRemoved.addListener(id=>{if(active?.tabId===id)stop();});
browser.tabs.onUpdated.addListener((id,change)=>{
  if(active?.tabId===id&&change.url&&conversationId(change.url)!==active.id)stop();
});
function start(tab,id){
  stop();
  active=createSession({tabId:tab.id,id});
  timer=setTimeout(stop,10*60*1000);
  return active;
}
async function acquire(tab,id,format){
  if(acquiring)throw new Error('Automatic acquisition already running');
  acquiring=true;
  let session;
  try{
    const same=active?.tabId===tab.id&&active.id===id;
    if(same&&!active.summary().omitted&&(active.historyCursor()!==undefined||active.summary().inflight)){
      session=active;
    }else{
      const safe=await browser.tabs.sendMessage(tab.id,{type:'transcript-reload-check'},{frameId:0});
      if(safe!==true)throw new Error('Finish generation or clear the draft before automatic reload');
      if(conversationId((await browser.tabs.get(tab.id)).url)!==id)throw new Error('Conversation changed');
      session=start(tab,id);
      await browser.tabs.reload(tab.id);
    }
    const check=()=>{if(active!==session)throw new Error('Acquisition cancelled or conversation changed');};
    async function send(message){
      check();
      try{return await browser.tabs.sendMessage(tab.id,message,{frameId:0});}
      catch(error){
        check();
        // The content script is briefly absent during ordinary navigation.
        if(String(error.message??error).includes('Receiving end does not exist'))return null;
        throw error;
      }
    }
    const state=await acquireHistory({
      session,check,
      scroll:direction=>send({type:'transcript-scroll',direction}),
      readDom:()=>send({type:'transcript-dom',anchor:null,idsOnly:true})
    });
    check();
    if(state.conversationId!==id)throw new Error('Conversation changed');
    const snapshot=session.snapshot(state.rows,{id:crypto.randomUUID(),exportedAt:new Date().toISOString()});
    if(snapshot.coverage.activePath!=='observed-complete')throw new Error('History is incomplete');
    const settings=await browser.storage.local.get({directory:''});
    check();
    const result=await save(snapshot,{format,directory:settings.directory});
    if(active===session)stop();
    return {ok:true,...result,coverage:snapshot.coverage,freshness:snapshot.capture.freshness};
  }catch(error){
    if(session&&active===session)stop();
    throw error;
  }finally{acquiring=false;}
}
async function download(body,mime,filename){
  if(new TextEncoder().encode(body).byteLength>64*1024*1024)throw new Error('Export exceeds 64 MiB');
  const url=URL.createObjectURL(new Blob([body],{type:mime+';charset=utf-8'}));
  try{
    const id=await browser.downloads.download({url,filename,conflictAction:'uniquify',saveAs:false});
    await new Promise((resolve,reject)=>{
      let timer;
      function done(error){clearTimeout(timer);browser.downloads.onChanged.removeListener(listener);error?reject(error):resolve();}
      function listener(delta){
        if(delta.id!==id)return;
        if(delta.state?.current==='complete')done();
        if(delta.state?.current==='interrupted')done(new Error('Download interrupted'));
      }
      browser.downloads.onChanged.addListener(listener);
      timer=setTimeout(()=>done(new Error('Download completion not confirmed')),60000);
      browser.downloads.search({id}).then(([item])=>{
        if(item?.state==='complete')done();
        else if(item?.state==='interrupted')done(new Error('Download interrupted'));
      },done);
    });
    return id;
  }finally{URL.revokeObjectURL(url);}
}
async function save(snapshot,{format='json',directory=''}){
  const digest=await semanticDigest(snapshot);
  if(format==='html')return {downloadId:await download(snapshotHtml(snapshot),'text/html','Transcripts/'+digest+'.html')};
  if(format!=='json')throw new Error('Unsupported format');
  if(directory){
    const result=await browser.runtime.sendNativeMessage(host,{type:'writeSnapshot',directory,snapshot});
    if(!result?.ok)throw new Error(result?.error??'Native host failed');
    return {digest,path:result.path,created:result.created};
  }
  return {digest,downloadId:await download(JSON.stringify(snapshot),'application/json','Transcripts/'+digest+'.json')};
}
browser.runtime.onMessage.addListener((message,sender)=>{
  if(message?.type!=='transcript-action')return false;
  return (async()=>{
    const fromPopup=sender.url===browser.runtime.getURL('popup.html');
    const fromContent=sender.tab&&sender.frameId===0&&conversationId(sender.url);
    if(!fromPopup&&!fromContent)throw new Error('Invalid action sender');
    const tab=fromPopup?await browser.tabs.get(message.tabId):sender.tab;
    const id=conversationId(tab?.url);
    if(!id)throw new Error('Open a ChatGPT conversation');
    if(!fromPopup&&message.action!=='visible')throw new Error('Invalid content action');
    if(message.action==='status')return {ok:true,observation:active?.tabId===tab.id&&active.id===id?active.summary():null};
    if(message.action==='stop'){if(active?.tabId===tab.id)stop();return {ok:true};}
    if(message.action==='start'){
      if(acquiring)throw new Error('Automatic acquisition already running');
      start(tab,id);
      return {ok:true};
    }
    if(message.action==='acquire')return await acquire(tab,id,message.format);
    if(!['visible','observed'].includes(message.action))throw new Error('Unknown action');
    if(message.action==='observed'&&acquiring)throw new Error('Automatic acquisition already running');
    const state=await browser.tabs.sendMessage(tab.id,{type:'transcript-dom',anchor:message.anchor??null,idsOnly:message.action==='observed'},{frameId:0});
    if(state?.conversationId!==id)throw new Error('Conversation changed');
    const metadata={id:crypto.randomUUID(),exportedAt:new Date().toISOString()};
    const session=active;
    const snapshot=message.action==='observed'&&session?.tabId===tab.id&&session.id===id?
      session.snapshot(state.rows,metadata):message.action==='visible'?
      visibleSnapshot({...metadata,...state}):null;
    if(!snapshot)throw new Error('Start observation first');
    const settings=await browser.storage.local.get({directory:''});
    const result=await save(snapshot,{format:message.format,directory:settings.directory});
    if(message.action==='observed'&&active===session)stop();
    return {ok:true,...result,coverage:snapshot.coverage,freshness:snapshot.capture.freshness};
  })().catch(error=>({ok:false,error:String(error.message??error)}));
});
