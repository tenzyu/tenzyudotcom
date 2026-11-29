/* global browser, getMessages, getMessageId, getConversationTitle, prepareExportClone, sanitizeExportFragment, showToast */
(() => {
  const route=/^\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/;
  const selector='.cphe-transcript-button';
  function state(start=0){
    const id=location.origin==='https://chatgpt.com'?route.exec(location.pathname)?.[1]:null;
    if(!id)throw new Error('Unsupported conversation URL');
    const rows=getMessages().slice(start).filter(m=>['user','assistant'].includes(m.role)).map(m=>{
      const clone=prepareExportClone(m.root);
      sanitizeExportFragment(clone);
      return {id:getMessageId(m.root),role:m.role,text:clone.textContent??''};
    });
    return {conversationId:id,title:getConversationTitle(),rows};
  }
  browser.runtime.onMessage.addListener(message=>message?.type==='CPHE_TRANSCRIPT_DOM_STATE'?Promise.resolve(state()):false);
  let queued=false;
  function inject(){
    if(queued)return;
    queued=true;
    setTimeout(()=>{
      queued=false;
      if(!route.test(location.pathname))return;
      for(const m of getMessages()){
        if(!['user','assistant'].includes(m.role)||m.root.querySelector(':scope > '+selector))continue;
        const button=document.createElement('button');
        button.type='button';button.className='cphe-transcript-button';
        button.textContent='Export visible JSON from here';
        button.addEventListener('click',async event=>{
          event.preventDefault();event.stopPropagation();
          try{
            const index=getMessages().findIndex(row=>row.root===m.root);
            if(index<0)throw new Error('Selected message is no longer visible');
            const result=await browser.runtime.sendMessage({type:'CPHE_TRANSCRIPT_VISIBLE',state:state(index)});
            showToast(result.ok?'Partial JSON and HTML downloads requested.':result.error);
          }catch(error){showToast(error.message||String(error));}
        });
        m.root.prepend(button);
      }
    },300);
  }
  new MutationObserver(inject).observe(document.documentElement,{childList:true,subtree:true});
  inject();
})();
