// Only fixed vocabulary and bounded counters cross the browser/receiver
// diagnostic boundary. No URLs, message contents, headers or query values.
export const NETWORK_EVENTS=Object.freeze([
  'fetch-seen','xhr-seen','admitted','endpoint-rejected','query-rejected',
  'method-rejected','scope-rejected','response-rejected','transport-rejected',
  'body-rejected','budget-rejected','json-response','sse-response','captured',
  'stream-observed','stream-unsupported','stream-failed'
]);
export const NATIVE_ASSEMBLY=Object.freeze(['waiting','assembly-rejected','queue-pending','queue-rejected','queued']);
export const NATIVE_REJECTIONS=Object.freeze(['none','scope','body','json','schema','budget','generating']);
const count=v=>Number.isSafeInteger(v)&&v>=0&&v<=1e9;
const bool=v=>typeof v==='boolean';
export const emptyNetworkCounts=()=>Object.fromEntries(NETWORK_EVENTS.map(k=>[k,0]));
export function validateAcquisitionStatus(value){
  if(!value||value.version!==1)throw Error('Invalid acquisition status');
  const n=value.network,a=value.native,d=value.delivery,s=value.stream;
  if(n!==null&&(!n||!bool(n.fetchHook)||!bool(n.xhrHook)||
    !['loading','interactive','complete','unknown'].includes(n.installedAtReadyState)||
    !['priorFetch','priorXHR','afterFetch','afterXHR'].every(k=>count(n[k]))||!n.counts||
    NETWORK_EVENTS.some(k=>!count(n.counts[k]))))throw Error('Invalid network diagnostic');
  if(!a||!count(a.accepted)||!count(a.rejected)||!NATIVE_ASSEMBLY.includes(a.assembly)||
    !NATIVE_REJECTIONS.includes(a.lastRejection))throw Error('Invalid native acquisition diagnostic');
  if(!d||d.pending!==null&&!count(d.pending)||!count(d.acknowledged))throw Error('Invalid delivery diagnostic');
  if(!s||!['not-observed','receiving','ended','interrupted'].includes(s.state)||!['visible','completed','rejected','unknownDelta'].every(k=>count(s[k])))throw Error('Invalid stream diagnostic');
  return {version:1,network:n===null?null:{fetchHook:n.fetchHook,xhrHook:n.xhrHook,
    installedAtReadyState:n.installedAtReadyState,priorFetch:n.priorFetch,priorXHR:n.priorXHR,afterFetch:n.afterFetch,afterXHR:n.afterXHR,
    counts:Object.fromEntries(NETWORK_EVENTS.map(k=>[k,n.counts[k]]))},
    native:{accepted:a.accepted,rejected:a.rejected,assembly:a.assembly,lastRejection:a.lastRejection},
    stream:{state:s.state,visible:s.visible,completed:s.completed,rejected:s.rejected,unknownDelta:s.unknownDelta},
    delivery:{pending:d.pending,acknowledged:d.acknowledged}};
}

export function acquisitionFinding(status){
  if(!status)return 'No current browser diagnostic';
  const {native,network,stream,delivery}=status;
  if(native.assembly==='queue-rejected')return 'Provider snapshot observed; local queue rejected it';
  if(native.assembly==='assembly-rejected')return 'Provider responses observed; history assembly rejected';
  if(native.lastRejection==='generating')return 'Provider conversation tree still generating; waiting for a later observed response';
  if(native.lastRejection!=='none'&&native.accepted===0)return 'Provider response rejected at admission ('+native.lastRejection+')';
  if(native.assembly==='queue-pending')return 'Provider snapshot observed; queue acknowledgement pending';
  if(native.assembly==='queued'||stream.completed>0){
    if(delivery.pending>0)return 'Provider content observed; page outbox has pending snapshots';
    return 'Provider content observed; consult durable archive for coverage';
  }
  if(stream.state==='receiving')return 'Provider stream observed; completion not established';
  if(stream.state==='interrupted'||stream.state==='ended')return 'Provider stream ended; no completed visible message established';
  if(!network)return 'Provider network diagnostic unavailable';
  const c=network.counts;
  if(!network.fetchHook||!network.xhrHook)return 'A network observation hook is unavailable or replaced';
  if(c.captured>0)return 'Provider response observed; no accepted snapshot in the current route';
  if(c['scope-rejected']||c['response-rejected']||c['body-rejected']||c['budget-rejected']||c['transport-rejected'])return 'Admitted response or transport rejected; inspect reason counters';
  if(c['stream-unsupported']||c['stream-failed'])return 'Provider stream transport or decoding unavailable';
  if(c['stream-observed'])return 'Known SSE response observed; visible stream schema, scope or completion not established';
  if(!c['fetch-seen']&&network.afterFetch||!c['xhr-seen']&&network.afterXHR)return 'Resource timing shows requests after installation without wrapper calls; content unknown';
  if(c['query-rejected']||c['endpoint-rejected'])return 'Unrecognized same-origin requests observed; conversation identity not established';
  if(network.priorFetch||network.priorXHR)return 'Requests started before tap installation; content unknown';
  return 'No provider conversation response observed; completeness unknown';
}
