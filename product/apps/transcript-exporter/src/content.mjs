import {conversationId} from './capture.mjs';

import {state,visibleNodes,acquisitionScroll,generationActive} from './dom.mjs';

browser.runtime.onMessage.addListener(message=>{
  if(message?.type==='transcript-dom')return Promise.resolve().then(()=>state(message.anchor,message.idsOnly));
  if(message?.type==='transcript-scroll')return Promise.resolve().then(()=>acquisitionScroll(message.direction));
  if(message?.type==='transcript-reload-check')return Promise.resolve().then(()=>{
    const composer=document.querySelector('#prompt-textarea');
    return !generationActive()&&
      !(composer?.value||composer?.textContent||'').trim()&&
      !composer?.querySelector('img,video,[contenteditable="false"]');
  });
  return false;
});
let queued=false;
function inject(){
  if(queued)return;queued=true;
  setTimeout(()=>{
    queued=false;
    if(!conversationId(location.href))return;
    for(const node of visibleNodes()){
      if(node.querySelector(':scope > .transcript-export-controls'))continue;
      const controls=document.createElement('span');controls.className='transcript-export-controls';
      for(const format of ['json','html']){
        const button=document.createElement('button');
        button.type='button';button.textContent='Export '+format.toUpperCase()+' from here';
        button.onclick=async event=>{
          event.preventDefault();event.stopPropagation();button.disabled=true;
          try{
            const result=await browser.runtime.sendMessage({type:'transcript-action',action:'visible',anchor:node.dataset.messageId,format});
            button.textContent=result.ok?'Exported '+format.toUpperCase():result.error;
          }catch(error){button.textContent=String(error.message??error);}
          finally{button.disabled=false;}
        };
        controls.append(button);
      }
      node.prepend(controls);
    }
  },250);
}
new MutationObserver(inject).observe(document.documentElement,{childList:true,subtree:true});
inject();
