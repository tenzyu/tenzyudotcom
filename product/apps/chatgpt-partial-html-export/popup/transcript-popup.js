/* global browser */
(() => {
  const main=document.querySelector('main'),status=document.getElementById('status');
  const heading=document.createElement('h2');heading.textContent='Transcript snapshots (experimental)';
  main.append(heading);
  const hint=document.createElement('p');
  hint.textContent='Observation is opt-in and lasts at most 10 minutes. After starting, refresh the conversation and manually load older pages or versions. JSON and derived HTML use Firefox Downloads. Freshness is not verified; visible export is partial.';
  main.append(hint);
  for(const [label,type] of [
    ['Start observing current conversation','CPHE_TRANSCRIPT_START'],
    ['Export observed JSON + HTML','CPHE_TRANSCRIPT_OBSERVED'],
    ['Export visible JSON + HTML','CPHE_TRANSCRIPT_VISIBLE'],
    ['Discard observed data','CPHE_TRANSCRIPT_STOP']
  ]){
    const button=document.createElement('button');button.type='button';button.textContent=label;
    button.onclick=async()=>{
      button.disabled=true;
      try{
        const [tab]=await browser.tabs.query({active:true,currentWindow:true});
        const result=await browser.runtime.sendMessage({type,tabId:tab?.id});
        status.textContent=!result?.ok?'Failed: '+(result?.error??'Unknown error'):
          type==='CPHE_TRANSCRIPT_START'?'Observation started. Refresh the conversation.':
          type==='CPHE_TRANSCRIPT_STOP'?'Observed data discarded.':
          'Downloads requested. '+result.coverage.activePath+'; freshness '+result.freshness+'.';
      }catch(error){status.textContent=error.message||String(error);}
      finally{button.disabled=false;}
    };
    main.append(button);
  }
})();
