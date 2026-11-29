/* global browser, getSettings, sanitizeRelativePath */
(() => {
  const modules=Promise.all([
    import(browser.runtime.getURL('transcript-core/chatgpt.mjs')),
    import(browser.runtime.getURL('transcript-core/index.mjs')),
    import(browser.runtime.getURL('src/response-tap.mjs')),
    import(browser.runtime.getURL('src/transcript-model.mjs'))
  ]);
  const MAX_TOTAL=32*1024*1024,MAX_RESPONSE=20*1024*1024,MAX_INFLIGHT=4,MAX_CAPTURES=128;
  let active=null;
  const inflight=new Map();
  const filterSpec={urls:['https://chatgpt.com/backend-api/conversations/*'],types:['xmlhttprequest']};
  function endSession(){
    const old=active;active=null;
    if(!old)return;
    clearTimeout(old.timer);
    for(const request of inflight.values())if(request.session===old){try{request.tap.abandon();}catch{}}
    old.captures.length=0;
  }
  function startTap(details){
    const session=active;
    if(!session||details.tabId!==session.tabId||details.frameId!==0||inflight.size>=MAX_INFLIGHT||session.captures.length>=MAX_CAPTURES)return;
    for(const source of [details.documentUrl,details.originUrl]) {
      if(!source)continue;
      try{if(new URL(source).origin!=='https://chatgpt.com')return;}catch{return;}
    }
    const route=session.adapter.matchRequest(details);
    if(route?.conversationId!==session.conversationId)return;
    let filter;
    try{filter=browser.webRequest.filterResponseData(details.requestId);}catch{return;}
    const request={session,status:null,tap:null};
    inflight.set(details.requestId,request);
    request.tap=session.tap.tapResponse(filter,{
      maxBytes:MAX_RESPONSE,
      reserve:bytes=>{
        if(active!==session||session.retained+session.buffered+bytes>MAX_TOTAL)return false;
        session.buffered+=bytes;return true;
      },
      release:bytes=>{session.buffered-=bytes;},
      onBody:(response,bytes)=>{
        if(active!==session||request.status!==200||session.captures.length>=MAX_CAPTURES)return;
        // Retain only response body and route metadata in memory, never request headers.
        session.retained+=bytes;
        session.captures.push({url:details.url,method:details.method,status:request.status,
          tabId:session.tabId,epoch:session.epoch,response});
      },
      onFinished:()=>inflight.delete(details.requestId)
    });
  }
  browser.webRequest.onBeforeRequest.addListener(startTap,filterSpec,['blocking']);
  browser.webRequest.onHeadersReceived.addListener(details=>{
    const request=inflight.get(details.requestId);
    if(request){request.status=details.statusCode;if(request.status!==200)try{request.tap.abandon();}catch{}}
  },filterSpec);
  browser.webRequest.onErrorOccurred.addListener(details=>{
    try{inflight.get(details.requestId)?.tap.abandon();}catch{}
  },filterSpec);
  browser.tabs.onRemoved.addListener(tabId=>{if(active?.tabId===tabId)endSession();});
  browser.tabs.onUpdated.addListener((tabId,change)=>{
    if(active?.tabId===tabId&&change.url&&active.model.conversationId(change.url)!==active.conversationId)endSession();
  });

  async function save(snapshot,core,model){
    const digest=await core.semanticDigest(snapshot),settings=await getSettings();
    const subdir=sanitizeRelativePath(settings.downloadsSubdir||'');
    const prefix=subdir?subdir+'/':'';
    const payloads=[['json',JSON.stringify(snapshot,null,2),'application/json'],['html',model.snapshotHtml(snapshot),'text/html']];
    const ids=[];
    for(const [ext,body,mime] of payloads){
      if(new TextEncoder().encode(body).byteLength>64*1024*1024)throw new Error('Export exceeds 64 MiB');
      const url=URL.createObjectURL(new Blob([body],{type:mime+';charset=utf-8'}));
      try{ids.push(await browser.downloads.download({url,filename:prefix+digest+'.'+ext,conflictAction:'uniquify',saveAs:false}));}
      finally{setTimeout(()=>URL.revokeObjectURL(url),30000);}
    }
    return {ok:true,digest,downloadIds:ids,coverage:snapshot.coverage,freshness:snapshot.capture.freshness};
  }
  browser.runtime.onMessage.addListener((message,sender)=>{
    if(!['CPHE_TRANSCRIPT_START','CPHE_TRANSCRIPT_OBSERVED','CPHE_TRANSCRIPT_VISIBLE','CPHE_TRANSCRIPT_STOP'].includes(message?.type))return false;
    return (async()=>{
      const [adapter,core,tap,model]=await modules;
      const fromPopup=sender.url===browser.runtime.getURL('popup/popup.html');
      if(!fromPopup&&message.type!=='CPHE_TRANSCRIPT_VISIBLE')throw new Error('Invalid transcript action sender');
      if(fromPopup&&message.type==='CPHE_TRANSCRIPT_STOP'){endSession();return {ok:true};}
      const tab=fromPopup?await browser.tabs.get(message.tabId):sender.tab;
      const id=model.conversationId(tab?.url);
      if(!id)throw new Error('Open a supported ChatGPT conversation first');
      if(message.type==='CPHE_TRANSCRIPT_START'){
        endSession();
        const session={tabId:tab.id,conversationId:id,epoch:crypto.randomUUID(),captures:[],retained:0,buffered:0,adapter,tap,model};
        active=session;
        session.timer=setTimeout(()=>{if(active===session)endSession();},10*60*1000);
        return {ok:true};
      }
      const state=fromPopup?await browser.tabs.sendMessage(tab.id,{type:'CPHE_TRANSCRIPT_DOM_STATE'}):message.state;
      if(state?.conversationId!==id)throw new Error('Conversation changed; retry');
      const metadata={conversationId:id,id:crypto.randomUUID(),exportedAt:new Date().toISOString()};
      if(message.type==='CPHE_TRANSCRIPT_VISIBLE'){
        const snapshot=model.visibleSnapshot({...metadata,title:state.title,rows:state.rows});
        return save(snapshot,core,model);
      }
      const session=active;
      if(session?.tabId!==tab.id||session.conversationId!==id||!session.captures.length)
        throw new Error('Start observation, refresh the page, then retry or export visible JSON.');
      if([...inflight.values()].some(r=>r.session===session))throw new Error('Response still loading; retry when settled');
      const snapshot=adapter.assembleChatGPT({...metadata,tabId:tab.id,epoch:session.epoch,captures:session.captures});
      const last=snapshot.messages[snapshot.activePath.at(-1)]?.providerId;
      if(!last||last!==state.rows.at(-1)?.id)throw new Error('Observed path does not match visible tail; refresh or export visible JSON.');
      const result=await save(snapshot,core,model);
      if(active===session)endSession();
      return result;
    })().catch(error=>({ok:false,error:error.message||String(error)}));
  });
})();
