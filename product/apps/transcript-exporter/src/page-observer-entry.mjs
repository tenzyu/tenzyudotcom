import {observeNetwork,CAPTURE_EVENT,READY_EVENT,STREAM_EVENT} from './page-observer.mjs';
import {domProbe,PROBE_REQUEST,PROBE_RESULT} from './diagnostic-probe.mjs';
const streams=new Map();
const observer=observeNetwork(window,record=>document.dispatchEvent(new CustomEvent(CAPTURE_EVENT,{detail:JSON.stringify(record)})),{
  emitStream:frame=>document.dispatchEvent(new CustomEvent(STREAM_EVENT,{detail:JSON.stringify(frame)})),
  observeStream:record=>{
    if(streams.size>=8&&!streams.has(record.route))return;
    streams.set(record.route,record);
  }
});
document.addEventListener(PROBE_REQUEST,event=>{
  const network=observer.report();
  const value=event.detail==='network'?{network:network.summary}:{dom:domProbe(document),streams:[...streams.values()],network:network.summary,routes:network.routes,omittedRoutes:network.omittedRoutes};
  document.dispatchEvent(new CustomEvent(PROBE_RESULT,{detail:JSON.stringify(value)}));
});
document.dispatchEvent(new Event(READY_EVENT));
