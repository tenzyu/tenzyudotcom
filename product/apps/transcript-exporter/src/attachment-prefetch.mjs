import {semanticDigest} from '../../../packages/transcript-core/src/index.mjs';
const cap=256*1024,uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function directDownloadURL(href,fileId){
  if(typeof fileId!=='string'||!/^file[-_][A-Za-z0-9_-]{1,128}$/.test(fileId))return null;
  try{
    const url=new URL(href);
    if(url.protocol!=='https:'||url.username||url.password||url.port||url.hash||!/(^|\.)oaiusercontent\.com$/.test(url.hostname))return null;
    if(!decodeURIComponent(url.pathname).split('/').includes(fileId))return null;
    return url.href;
  }catch{return null;}
}
export function findAttachmentCandidates(document,snapshot){
  const candidates=[];
  for(const [messageId,m] of Object.entries(snapshot.messages)){
    if(!uuid.test(m.providerId))continue;
    const node=document.querySelector('[data-message-id="'+m.providerId+'"]');if(!node)continue;
    for(const [partIndex,p] of m.parts.entries()){
      if(p.kind!=='file'||p.availability!=='reference-only')continue;
      let file;try{file=JSON.parse(p.text);}catch{continue;}
      if(!Number.isSafeInteger(file.size)||file.size<0||file.size>cap||typeof file.name!=='string')continue;
      const link=[...node.querySelectorAll('a[href]')].find(a=>directDownloadURL(a.href,file.id)&&
        (a.getAttribute('download')===file.name||a.textContent.trim()===file.name));
      if(link)candidates.push({messageId,partIndex,file,url:directDownloadURL(link.href,file.id)});
    }
  }
  return candidates;
}
export function createAttachmentPrefetcher({request,getToken,status=()=>{}}){
  let running=false,scope='',attempted=new Set();
  function http(options){return new Promise((resolve,reject)=>{
    let handle;handle=request({...options,anonymous:true,redirect:'error',timeout:15000,
      onprogress:e=>{if(options.cap!==undefined&&e.loaded>options.cap){handle?.abort();reject(Error('Attachment exceeds byte limit'));}},
      onload:r=>{if(r.status!==200||r.finalUrl&&r.finalUrl!==options.url)return reject(Error('Attachment request HTTP '+r.status));resolve(r);},
      onerror:()=>reject(Error('Attachment request failed')),ontimeout:()=>reject(Error('Attachment request timed out')),onabort:()=>reject(Error('Attachment request aborted'))});
  });}
  return async function prefetch(snapshot,candidates){
    if(running||!candidates.length)return;
    running=true;
    try{
      const token=await getToken();if(!/^[a-f0-9]{64}$/.test(token))return;
      const nextScope=snapshot.source.conversationId;
      if(scope!==nextScope){scope=nextScope;attempted=new Set();}
      const digest=await semanticDigest(snapshot);
      const auth={Authorization:'Bearer '+token};
      for(const item of candidates.slice(0,16)){
        const {messageId,partIndex,file,url}=item;
        const key=JSON.stringify([file.id,file.name,file.size,url]);
        if(attempted.has(key)||attempted.size>=128||!directDownloadURL(url,file.id))continue;
        const endpoint='http://127.0.0.1:17383/v1/attachments?'+new URLSearchParams({id:digest,message:messageId,part:String(partIndex)});
        let receipt;
        try{receipt=JSON.parse((await http({method:'GET',url:endpoint,headers:auth})).responseText);}catch{continue;}
        if(receipt.archived){attempted.add(key);continue;}
        attempted.add(key);
        try{
          const remote=await http({method:'GET',url,responseType:'arraybuffer',cap:file.size});
          if(!(remote.response instanceof ArrayBuffer)||remote.response.byteLength!==file.size)throw Error('Attachment size mismatch');
          const result=JSON.parse((await http({method:'POST',url:endpoint,headers:{...auth,'Content-Type':'application/octet-stream'},data:remote.response})).responseText);
          if(result.archived!==true)throw Error('Attachment receipt mismatch');status('Archived '+file.name);
        }catch(e){status(String(e.message??e));}
      }
    }finally{running=false;}
  };
}
