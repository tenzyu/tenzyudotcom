import {emptyNetworkCounts} from '../../../packages/transcript-core/src/acquisition-status.mjs';
// A diagnostic observes ordinary responses; it never issues provider requests.
// No message text, request body, headers, URLs with query strings, or credentials leave the page.
export const PROBE_REQUEST='tenzyu:transcript-probe-request:v1';
export const PROBE_RESULT='tenzyu:transcript-probe-result:v1';
const safeSegments=new Set(['backend-api','backend-anon','f','conversation','conversations','stream','messages','response','responses','chat','completions','v1','v2','v3','prepare','resume','continue']);
const knownKeys=new Set(['type','event','data','message','messages','delta','deltas','content','parts','text','p','o','v','op','path','value','conversation_id','message_id','id','author','role','recipient','channel','metadata','status','finish_reason','done','error','sequence','index','patch','patches','content_type','current_node','parent_id']);
export function routeShape(url){return new URL(url).pathname.split('/').slice(0,12).map(s=>!s||safeSegments.has(s)?s:':segment').join('/');}
// Report bounded metadata even for unknown routes, without reading their
// bodies. Timing entries are evidence of earlier requests, not proof that
// they contained a conversation or that Resource Timing is exhaustive.
export function createNetworkProbe(page){
  const counts=emptyNetworkCounts(),routes=new Map(),installed=page.performance?.now?.()??0;
  const ready=page.document?.readyState,installedAtReadyState=['loading','interactive','complete'].includes(ready)?ready:'unknown';
  const scope=new URL(page.location.href).origin;
  let omittedRoutes=0;
  function note(request,event){
    if(!Object.hasOwn(counts,event))return;
    counts[event]=Math.min(1e9,counts[event]+1);
    const route=routeShape(request.url),method=['GET','POST'].includes(request.method)?request.method:'OTHER';
    const key=JSON.stringify([request.transport,method,route,event]);
    if(!routes.has(key)&&routes.size>=24){omittedRoutes=Math.min(1e9,omittedRoutes+1);return;}
    routes.set(key,Math.min(1e9,(routes.get(key)??0)+1));
  }
  function report(hooks){
    let priorFetch=0,priorXHR=0,afterFetch=0,afterXHR=0;
    try{
      for(const r of page.performance?.getEntriesByType?.('resource')??[]){
        if(new URL(r.name).origin!==scope)continue;
        if(r.initiatorType==='fetch'){if(r.startTime<installed)priorFetch++;else afterFetch++;}
        if(r.initiatorType==='xmlhttprequest'){if(r.startTime<installed)priorXHR++;else afterXHR++;}
      }
    }catch{}
    return {summary:{...hooks,installedAtReadyState,priorFetch,priorXHR,afterFetch,afterXHR,counts:{...counts}},
      routes:[...routes].map(([key,count])=>({route:JSON.parse(key),count})),omittedRoutes};
  }
  return {note,report};
}
export function eventShape(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return [];
  const keys=Object.keys(value);
  return [...keys.filter(k=>knownKeys.has(k)).sort(),...(keys.some(k=>!knownKeys.has(k))?[':other']:[])];
}
export async function streamShape(response){
  const reader=response.body?.getReader();if(!reader)return [];
  const decoder=new TextDecoder(),shapes=new Set();let pending='',bytes=0,timer;
  const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),3000)});
  try{
    while(bytes<65536&&shapes.size<12){
      const chunk=await Promise.race([reader.read(),timeout]);if(!chunk||chunk.done)break;
      bytes+=chunk.value.byteLength;if(bytes>65536)break;
      pending+=decoder.decode(chunk.value,{stream:true});
      let end;
      while((end=pending.indexOf('\n'))>=0){
        const line=pending.slice(0,end).trimEnd();pending=pending.slice(end+1);
        if(!line.startsWith('data:'))continue;
        const raw=line.slice(5).trim();if(raw==='[DONE]'){shapes.add('[DONE]');continue;}
        try{const keys=eventShape(JSON.parse(raw));if(keys.length)shapes.add(keys.join(','));}catch{}
      }
    }
  }finally{clearTimeout(timer);void reader.cancel().catch(()=>{});}
  return [...shapes];
}
export function domProbe(document){
  const selectors={ids:'[data-message-id]',roles:'[data-message-author-role]',combined:'[data-message-id][data-message-author-role]',turns:'[data-testid^="conversation-turn"]',articles:'article',main:'main',markdown:'.markdown',stop:'[data-testid="stop-button"]',iframes:'iframe',svg:'main svg'};
  const counts={};
  for(const [key,selector] of Object.entries(selectors))counts[key]=document.querySelectorAll(selector).length;
  // Open shadow roots only, bounded by the inspected element count. Do not inspect iframe contents.
  let inspected=0,roots=0,shadowIds=0,shadowRoles=0;
  const queue=[document];
  for(let i=0;i<queue.length&&inspected<20000;i++){
    const root=queue[i];
    for(const node of root.querySelectorAll('*')){
      if(++inspected>20000)break;
      if(node.shadowRoot&&queue.length<128){roots++;shadowIds+=node.shadowRoot.querySelectorAll(selectors.ids).length;shadowRoles+=node.shadowRoot.querySelectorAll(selectors.roles).length;queue.push(node.shadowRoot);}
    }
  }
  return {...counts,openShadowRoots:roots,shadowIds,shadowRoles,inspected};
}
