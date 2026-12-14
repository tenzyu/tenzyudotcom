import {state,visibleNodes,acquisitionScroll,generationActive} from './dom.mjs';
import {createOutbox} from './archive-outbox.mjs';
import {createAutoArchive} from './auto-archive.mjs';
import {acquireHistory} from './acquire.mjs';
import {CAPTURE_EVENT,READY_EVENT,STREAM_EVENT} from './page-observer.mjs';
import {domProbe,PROBE_REQUEST,PROBE_RESULT} from './diagnostic-probe.mjs';
import {createAttachmentPrefetcher,findAttachmentCandidates} from './attachment-prefetch.mjs';
import {createMessageJump,discoverRevision} from './source-navigation.mjs';
import {createLivePublisher,liveFrame} from './live-sync.mjs';
import {createTailReader} from './rendered-tail.mjs';
import {createPresentationCollector} from './presentation-collector.mjs';
import {plainPrompt,evidenceAfterPrompt} from '../../../packages/transcript-core/src/rendered-evidence.mjs';
import {validateAcquisitionStatus,acquisitionFinding} from '../../../packages/transcript-core/src/acquisition-status.mjs';

if(!GM_info.isIncognito){
  const endpoint='http://127.0.0.1:17383/v1/snapshots';
  let acquisition='Waiting for conversation',delivery='No delivery attempted',timer,writing=false,dirty=false,pagination=null,interaction=0;
  let tapReady=false,received=0,queued=0,acknowledged=0,attempts=0,lastError='None';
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
  let pageProbe=null,pendingSnapshots=null,lastNetworkProbe=-Infinity;
  const refreshPending=()=>outbox.count().then(count=>{pendingSnapshots=count;},()=>{pendingSnapshots=null;});
  document.addEventListener(PROBE_RESULT,event=>{
    if(typeof event.detail!=='string'||event.detail.length>8192)return;
    try{pageProbe=JSON.parse(event.detail);}catch{}
  });
  function pipelineStatus(){
    const current=archive.route(),stream=streamState?.conversationId===current?.id?streamState:null,stats=stream?.stats??{};
    const counter=key=>Number.isSafeInteger(stats[key])&&stats[key]>=0&&stats[key]<=1e9?stats[key]:0;
    const value={version:1,network:pageProbe?.network??null,native:archive.status(),
      stream:{state:!stream?'not-observed':stream.interrupted?'interrupted':stream.ended?'ended':'receiving',
        visible:counter('visible'),completed:counter('completed'),rejected:counter('rejected'),unknownDelta:counter('unknownDelta')},
      delivery:{pending:pendingSnapshots,acknowledged:Math.min(1e9,acknowledged)}};
    try{return validateAcquisitionStatus(value);}catch{return validateAcquisitionStatus({...value,network:null});}
  }
  function refreshNetworkProbe(){
    if(performance.now()-lastNetworkProbe<3000)return;
    lastNetworkProbe=performance.now();
    pageProbe=null;document.dispatchEvent(new CustomEvent(PROBE_REQUEST,{detail:'network'}));
    void refreshPending();
  }
  let liveStatus='Not connected',streamState=null,streamStatus='No observed stream',streamStats=null;
  const readTail=createTailReader(document);
  let presentationStatus='Not captured';
  const publishLive=createLivePublisher({read:(session,sequence)=>{
    const current=archive.route();let tail=null;
    if(current){try{tail=readTail(current.id);presentationStatus=tail?'Rendered text · '+tail.text.length+' characters':'No rendered main text';}catch(e){presentationStatus='Capture rejected: '+String(e.message??e);}}
    refreshNetworkProbe();
    const frame=liveFrame(session,sequence,archive.snapshot(),streamState,tail);
    if(frame)frame.acquisition=pipelineStatus();
    return frame;
  },request:options=>GM_xmlhttpRequest(options),getToken:()=>GM.getValue('receiver-token',''),status:value=>{liveStatus=value;}});
  setInterval(()=>{void publishLive();},750);
  let artifactStatus='Waiting for rendered content';
  const collectPresentation=createPresentationCollector({request:opts=>GM_xmlhttpRequest(opts),getToken:()=>GM.getValue('receiver-token',''),status:value=>{artifactStatus=value;}});
  const collectCurrent=()=>{const snapshot=archive.snapshot(),route=archive.route();if(snapshot&&route&&!generationActive())void collectPresentation(document,snapshot,()=>archive.route()===route).catch(e=>{artifactStatus=String(e.message??e);});};
  setInterval(collectCurrent,5000);
  let evidenceAnchor=null,evidenceBusy=false,evidenceLast='',evidenceStatus='No durable user anchor';
  async function saveRenderedEvidence(){
    const anchor=evidenceAnchor;
    if(evidenceBusy||!anchor||archive.route()!==anchor.route||anchor.closed)return;
    const tail=readTail(anchor.route.id),text=tail&&evidenceAfterPrompt(tail.text,anchor.prompt);
    if(!text||text===evidenceLast)return;
    evidenceBusy=true;
    try{
      const token=await GM.getValue('receiver-token','');
      if(!/^[a-f0-9]{64}$/.test(token)||evidenceAnchor!==anchor||anchor.closed)return;
      const url='http://127.0.0.1:17383/v1/rendered-evidence';
      const result=await new Promise((resolve,reject)=>GM_xmlhttpRequest({
        method:'POST',url,anonymous:true,redirect:'error',timeout:15000,
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        data:JSON.stringify({digest:anchor.digest,messageId:anchor.messageId,rendered:tail.text}),
        onload:r=>{if(r.status!==200||r.finalUrl&&r.finalUrl!==url)return reject(Error('Rendered evidence HTTP '+r.status));try{resolve(JSON.parse(r.responseText));}catch{reject(Error('Invalid receipt'));}},
        onerror:()=>reject(Error('Rendered evidence unavailable')),ontimeout:()=>reject(Error('Rendered evidence timeout')),onabort:()=>reject(Error('Rendered evidence aborted'))
      }));
      if(evidenceAnchor===anchor){if(result.saved){evidenceLast=text;evidenceStatus='Rendered evidence saved';}else evidenceStatus='Rendered evidence: '+result.reason;}
    }catch(e){evidenceStatus=String(e.message??e);}finally{evidenceBusy=false;}
  }
  setInterval(()=>{void saveRenderedEvidence();},3000);
  // Editing a subsequent prompt terminates the previous rendered-evidence
  // acquisition epoch even when the next stream is not observed.
  document.addEventListener('beforeinput',event=>{if(event.isTrusted&&event.target?.closest?.('textarea,[contenteditable],[role="textbox"]')&&evidenceAnchor)evidenceAnchor.closed=true;},{capture:true});
  let flushing=null,attachmentStatus='No eligible attachment',revisionStatus='No observed revision anchor';
  const jump=createMessageJump();
  const prefetch=createAttachmentPrefetcher({request:options=>GM_xmlhttpRequest(options),getToken:()=>GM.getValue('receiver-token',''),status:text=>{attachmentStatus=text;}});
  const prefetchCurrent=()=>{const snapshot=archive.snapshot();if(snapshot)void prefetch(snapshot,findAttachmentCandidates(document,snapshot)).catch(e=>{attachmentStatus=String(e.message??e);});};
  const flush=()=>{
    if(flushing){void outbox.flush().catch(()=>{});return flushing;}
    flushing=outbox.flush().then(count=>{
      acknowledged+=count;
      if(count)delivery='Receiver acknowledged '+count+' snapshot(s)';
      prefetchCurrent();collectCurrent();
    },error=>{delivery=String(error.message??error);}).finally(()=>{flushing=null;void refreshPending();});
    return flushing;
  };
  function schedule(){
    dirty=true;
    if(timer===undefined)timer=setTimeout(()=>{
      timer=undefined;void reconcile();
    },900);
  }
  async function reconcile(){
    if(writing)return;
    writing=true;
    try{
      dirty=false;
      attempts++;
      if(!archive.route()){acquisition='Unsupported or non-conversation URL';return;}
      const hasDom=visibleNodes().length>0;
      jump(location.hash,document);
      if(generationActive()){acquisition='Waiting for generation to finish';schedule();return;}
      {
        const result=await archive.reconcile();
        if(result){queued++;acquisition='Queued '+result.coverage;const ids=new Set(result.snapshot.activePath.map(k=>result.snapshot.messages[k].providerId));if(streamState?.conversationId===result.snapshot.source.conversationId&&streamState.ended&&streamState.rows.every(r=>ids.has(r.id)))streamState=null;void flush();void publishLive();}
        else acquisition=archive.networkError()??'No new snapshot';
        const session=archive.route();
        if(!hasDom||!session||interaction||document.visibilityState!=='visible')return;
        let cursor;
        try{cursor=archive.cursor();}catch{return;}
        if(cursor===null){const snapshot=archive.snapshot();if(snapshot)revisionStatus=discoverRevision(document,snapshot,session);prefetchCurrent();return;}
        if(cursor===undefined||pagination===session)return;
        pagination=session;
        const before=interaction;
        const check=()=>{if(archive.route()!==session||interaction!==before||generationActive()||document.visibilityState!=='visible')throw new Error('Pagination interrupted');};
        void acquireHistory({
          session:{historyCursor:()=>archive.cursor(),summary:()=>({inflight:0,omitted:0})},
          check,scroll:direction=>acquisitionScroll(direction),readDom:()=>state()
        }).then(schedule,error=>{lastError=String(error.message??error);});
      }
    }catch(error){lastError=String(error.message??error);acquisition='Capture failed';}
    finally{writing=false;if(dirty)schedule();}
  }
  document.addEventListener(STREAM_EVENT,event=>{
    if(typeof event.detail!=='string'||event.detail.length>8*1024*1024)return;
    try{
      const frame=JSON.parse(event.detail),session=archive.route();
      if(!session||frame.conversationId!==session.id||!Array.isArray(frame.rows)||!Array.isArray(frame.completed))return;
      const newUser=frame.rows.filter(r=>r.role==='user').at(-1);
      if(newUser&&evidenceAnchor&&newUser.id!==evidenceAnchor.anchorId)evidenceAnchor.closed=true;
      streamState=frame;streamStats=frame.stats??null;
      streamStatus=frame.interrupted?'Transport interrupted; completed messages retained':frame.ended?'Stream ended':frame.rows.length?'Receiving visible stream messages':'Waiting for visible messages';
      void publishLive();
      if(frame.completed.length){
        const base=archive.snapshot(),messages={},activePath=[];
        const completed=frame.completed.filter(m=>m.role==='user'||m.role==='assistant');
        for(const m of completed){const key='m'+activePath.length;messages[key]=m;activePath.push(key);}
        const snapshot={schemaVersion:1,id:crypto.randomUUID(),source:{provider:'chatgpt',conversationId:session.id},title:base?.title??document.title,
          createdAt:null,updatedAt:null,exportedAt:new Date().toISOString(),
          capture:{method:'observed-stream',freshness:'unverified',rawRecordCount:completed.length},
          coverage:{activePath:'partial',revisions:'not-loaded',assets:'unavailable'},messages,activePath,revisions:[]};
        void outbox.enqueue(snapshot).then(async digest=>{
          queued++;streamStatus='Completed visible messages queued';
          const user=activePath.filter(k=>messages[k].role==='user').at(-1),prompt=user&&plainPrompt(messages[user]);
          if(prompt&&archive.route()===session&&streamState?.rows.some(r=>r.role==='user'&&r.id===messages[user].providerId)&&evidenceAnchor?.anchorId!==messages[user].providerId){
            evidenceAnchor={route:session,digest,messageId:user,prompt,anchorId:messages[user].providerId};evidenceLast='';
          }
          await flush();
          void saveRenderedEvidence();
        },e=>{streamStatus='Stream persistence: '+String(e.message??e);}).catch(e=>{streamStatus='Stream persistence: '+String(e.message??e);});
      }
    }catch(e){streamStatus='Stream rejected: '+String(e.message??e);}
  });
  document.addEventListener(CAPTURE_EVENT,event=>{
    if(typeof event.detail!=='string'||event.detail.length>48*1024*1024)return;
    try{if(archive.receive(JSON.parse(event.detail))){received++;schedule();}}catch(error){lastError=String(error.message??error);}
  });
  document.addEventListener(READY_EVENT,()=>{tapReady=true;},{once:true});
  try{
    Promise.resolve(GM_addElement('script',{textContent:__TRANSCRIPT_PAGE_TAP__}))
      .then(node=>node?.remove()).catch(error=>{lastError='Page tap: '+String(error.message??error);});
  }catch(error){lastError='Page tap: '+String(error.message??error);}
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
  observer.observe(document,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['data-message-id','data-message-author-role','data-testid']});
  window.addEventListener('popstate',schedule);
  window.addEventListener('hashchange',schedule);
  window.addEventListener('pageshow',schedule);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){schedule();void flush();}});
  GM_registerMenuCommand('Pair local transcript archive',async()=>{
    const token=prompt('Local receiver token (64 hexadecimal characters)');
    if(token===null)return;
    if(!/^[a-f0-9]{64}$/.test(token.trim()))return alert('Invalid receiver token');
    await GM.setValue('receiver-token',token.trim());await flush();schedule();
  });
  GM_registerMenuCommand('Transcript archive status',async()=>{
    const route=archive.route();
    const pending=await outbox.count();pendingSnapshots=pending;
    pageProbe=null;document.dispatchEvent(new Event(PROBE_REQUEST));
    alert([
      'Transcript Archive '+__TRANSCRIPT_VERSION__,
      'Acquisition finding: '+acquisitionFinding(pipelineStatus()),
      'Network evidence (current page; redacted): '+JSON.stringify(pageProbe?.network??null),
      'Observed route stages: '+JSON.stringify(pageProbe?.routes??[]),
      'Live sync: '+liveStatus,
      'Rendered text: '+presentationStatus,
      'Presentation artifacts: '+artifactStatus,
      'Rendered evidence: '+evidenceStatus,
      'Stream acquisition: '+streamStatus,
      'Stream counters: '+JSON.stringify(streamStats),
      'Attachment prefetch: '+attachmentStatus,
      'Revision discovery: '+revisionStatus,
      'Conversation route: '+(route?'recognized':'not recognized'),
      'Message ID nodes: '+document.querySelectorAll('[data-message-id]').length,
      'Author role nodes: '+document.querySelectorAll('[data-message-author-role]').length,
      'Combined nodes: '+document.querySelectorAll('[data-message-id][data-message-author-role]').length,
      'Visible messages: '+visibleNodes().length,
      'Page realm DOM: '+(pageProbe?JSON.stringify(pageProbe.dom):'No probe response'),
      'Userscript realm DOM: '+JSON.stringify(domProbe(document)),
      'Observed stream schemas: '+(pageProbe?JSON.stringify(pageProbe.streams):'Unavailable'),
      'Generation active: '+generationActive(),
      'Network tap ready: '+tapReady,
      'Observed responses: '+received,
      'Network assembly: '+(archive.networkError()??'No rejection'),
      'Capture attempts: '+attempts,
      'Acquisition: '+acquisition,
      'Queued this page: '+queued,
      'Pending snapshots: '+pending,
      'Acknowledged this page: '+acknowledged,
      'Delivery: '+delivery,
      'Last error: '+lastError
    ].join('\n'));
  });
  GM_registerMenuCommand('Retry pending snapshots',()=>{void flush();schedule();});
  setInterval(()=>{void flush();},30000);
  // Recovery when a framework changes visibility without a watched DOM mutation.
  setInterval(()=>{if(!queued&&document.visibilityState==='visible')schedule();},5000);
  schedule();void flush();
}
