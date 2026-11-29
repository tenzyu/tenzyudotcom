import {conversationId} from './capture.mjs';

const selector='[data-message-id][data-message-author-role]';
const partsOf=node=>{
  const clone=node.cloneNode(true);
  clone.querySelectorAll('button,script,style,iframe,object,embed,[hidden],[aria-hidden="true"],.transcript-export-controls').forEach(x=>x.remove());
  const parts=[{kind:'markdown',text:clone.textContent??'',language:null,availability:'inline'}];
  for(const pre of clone.querySelectorAll('pre code'))parts.push({kind:'code',text:pre.textContent??'',language:null,availability:'inline'});
  if(clone.querySelector('img'))parts.push({kind:'image',text:'Image bytes not captured',language:null,availability:'unavailable'});
  return parts;
};
function visibleNodes(){
  return [...document.querySelectorAll(selector)].filter(node=>
    ['user','assistant'].includes(node.dataset.messageAuthorRole)&&node.getClientRects().length>0&&
    getComputedStyle(node).visibility==='visible'&&!node.closest('[aria-hidden="true"],[hidden]'));
}
function state(anchor){
  const id=conversationId(location.href);
  if(!id)throw new Error('Unsupported conversation URL');
  const nodes=visibleNodes();
  const index=anchor===null?0:nodes.findIndex(node=>node.dataset.messageId===anchor);
  if(index<0)throw new Error('Selected message is no longer visible');
  return {conversationId:id,title:document.title,rows:nodes.slice(index).map(node=>({
    id:node.dataset.messageId,role:node.dataset.messageAuthorRole,parts:partsOf(node)
  }))};
}
browser.runtime.onMessage.addListener(message=>message?.type==='transcript-dom'?Promise.resolve().then(()=>state(message.anchor)):false);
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
