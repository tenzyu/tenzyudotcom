void (async()=>{
const status=document.querySelector('#status'),directory=document.querySelector('#directory');
const [tab]=await browser.tabs.query({active:true,currentWindow:true});
async function action(name,format){
  try{
    if(name==='acquire')status.textContent='Acquiring history…';
    const result=await browser.runtime.sendMessage({type:'transcript-action',tabId:tab?.id,action:name,format});
    if(!result?.ok)throw new Error(result?.error??'Unknown error');
    if(name==='status')status.textContent=result.observation?
      'Observed '+result.observation.captures+' responses; '+result.observation.inflight+' loading; '+result.observation.omitted+' omitted.':'No active observation';
    else if(name==='start')status.textContent='Observation started. Refresh conversation.';
    else if(name==='stop')status.textContent='Observation discarded.';
    else status.textContent='Exported. '+result.coverage.activePath+'; freshness '+result.freshness+'.';
  }catch(error){status.textContent=String(error.message??error);}
}
directory.value=(await browser.storage.local.get({directory:''})).directory;
document.querySelector('#settings').onsubmit=async event=>{
  event.preventDefault();
  await browser.storage.local.set({directory:directory.value.trim()});
  status.textContent='Directory saved.';
};
for(const button of document.querySelectorAll('[data-action]'))button.onclick=async()=>{
  button.disabled=true;try{await action(button.dataset.action,button.dataset.format);}finally{button.disabled=false;}
};
await action('status');

})();
