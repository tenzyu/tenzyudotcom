import {conversationId,createSession,visibleSnapshot,origin} from './capture.mjs';
import {semanticDigest} from '../../../packages/transcript-core/src/index.mjs';
import {snapshotHtml} from './html.mjs';

let active=null,timer;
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
      stop();
      active=createSession({tabId:tab.id,id});
      timer=setTimeout(stop,10*60*1000);
      return {ok:true};
    }
    if(!['visible','observed'].includes(message.action))throw new Error('Unknown action');
    const state=await browser.tabs.sendMessage(tab.id,{type:'transcript-dom',anchor:message.anchor??null},{frameId:0});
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
