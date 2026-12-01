// A diagnostic observes ordinary responses; it never issues provider requests.
// No message text, request body, headers, URLs with query strings, or credentials leave the page.
export const PROBE_REQUEST='tenzyu:transcript-probe-request:v1';
export const PROBE_RESULT='tenzyu:transcript-probe-result:v1';
const safeSegments=new Set(['backend-api','backend-anon','f','conversation','conversations','stream','messages','response','responses','chat','completions','v1','v2','v3','prepare','resume','continue']);
const knownKeys=new Set(['type','event','data','message','messages','delta','deltas','content','parts','text','p','o','v','op','path','value','conversation_id','message_id','id','author','role','recipient','channel','metadata','status','finish_reason','done','error','sequence','index','patch','patches','content_type','current_node','parent_id']);
export function routeShape(url){return new URL(url).pathname.split('/').map(s=>!s||safeSegments.has(s)?s:':segment').join('/');}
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
