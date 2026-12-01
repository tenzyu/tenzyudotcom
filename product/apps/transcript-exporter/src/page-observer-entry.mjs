import {observeFetch,CAPTURE_EVENT,READY_EVENT} from './page-observer.mjs';
import {domProbe,PROBE_REQUEST,PROBE_RESULT} from './diagnostic-probe.mjs';
const streams=new Map();
observeFetch(window,record=>document.dispatchEvent(new CustomEvent(CAPTURE_EVENT,{detail:JSON.stringify(record)})),{
  observeStream:record=>{
    if(streams.size>=8&&!streams.has(record.route))return;
    streams.set(record.route,record);
  }
});
document.addEventListener(PROBE_REQUEST,()=>{
  const value={dom:domProbe(document),streams:[...streams.values()]};
  document.dispatchEvent(new CustomEvent(PROBE_RESULT,{detail:JSON.stringify(value)}));
});
document.dispatchEvent(new Event(READY_EVENT));
