import {createServer} from 'node:http';
import {Worker} from 'node:worker_threads';
import {readFile,mkdtemp,rm,readdir} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createLiveBroker} from './live-broker.mjs';
import {createConversationProjection,ProjectionLimit} from './conversation.mjs';
import {mergedPathCoverage,serializeMergedExport} from './merged-export.mjs';
import {attachmentReference,loadAttachment,attachBytes,attachmentInfo} from '../../../packages/transcript-storage/src/attachments.mjs';
import {getOrganization,setOrganization,getObservation,getMessage,readMessagePayloads,searchMessageKeys,initializeArchive,archiveGeneration,searchIndexStatus,SearchIndexBuilding} from '../../../packages/transcript-storage/src/archive-db.mjs';
import {listRenderedEvidence} from '../../../packages/transcript-storage/src/rendered-evidence.mjs';
import {listRenderedObservations,listRenderedOnlyConversations} from '../../../packages/transcript-storage/src/rendered-observations.mjs';
import {projectArchiveEvidence} from '../../../packages/transcript-core/src/archive-completeness.mjs';
import {presentationContext,loadPresentation} from '../../../packages/transcript-storage/src/presentation-store.mjs';
import {findDownloadCandidates,adoptDownload} from '../../../packages/transcript-storage/src/downloads.mjs';
import {createArchiveScanner,loadArchive,archiveUsage} from '../../../packages/transcript-storage/src/index.mjs';
const html=await readFile(new URL('./viewer.html',import.meta.url),'utf8');
let bundled;
async function bundle(){
  const dir=await mkdtemp(join(tmpdir(),'transcript-viewer-'));
  try{
    const out=join(dir,'viewer.js');
    await promisify(execFile)('bun',['build',fileURLToPath(new URL('./viewer.jsx',import.meta.url)),'--target=browser','--format=esm','--outfile='+out],{timeout:30000});
    return await readFile(out);
  }finally{await rm(dir,{recursive:true,force:true});}
}
async function readJSON(req){
  const chunks=[];let length=0;
  for await(const chunk of req){length+=chunk.length;if(length>16384)throw Error('Request too large');chunks.push(chunk);}
  return JSON.parse(Buffer.concat(chunks,length).toString());
}
const inlineType=mime=>{
  if(typeof mime!=='string')return null;
  if(mime.startsWith('text/'))return 'text/plain; charset=utf-8';
  return ['image/png','image/jpeg','image/webp','image/gif','video/mp4','video/webm','audio/mpeg','audio/ogg','audio/wav'].includes(mime)?mime:null;
};
const css=await readFile(new URL('./viewer.css',import.meta.url),'utf8');
async function designSystem(){
  const url=import.meta.resolve('@tenzyu/ui/styles.css'),root=dirname(fileURLToPath(url));
  const stylesheet=await readFile(fileURLToPath(url),'utf8').catch(error=>{throw Error('Shared UI build unavailable. Run bun nx run ui:build before starting the viewer.',{cause:error});});
  const fonts=new Map();
  for(const name of await readdir(join(root,'assets'))){if(/^[A-Za-z0-9_.-]+\.woff2$/.test(name))fonts.set('/assets/'+name,join(root,'assets',name));}
  return {stylesheet,fonts};
}
let sharedDesign;

export async function startViewer(directory,port=0,{progress}={}){
  await initializeArchive(directory,{progress});
  progress?.('Preparing viewer…');
  const [js,design]=await Promise.all([bundled??=bundle().catch(error=>{bundled=null;throw error;}),sharedDesign??=designSystem().catch(error=>{sharedDesign=null;throw error;})]);
  let current,tail=Promise.resolve(),cached=null,projectionTail=Promise.resolve(),uploadActive=false;
  const scanner=createArchiveScanner(directory),scans=new Map(),broker=createLiveBroker(directory);
  const reconcile=(query='')=>{
    if(scans.has(query))return scans.get(query);
    const result=tail.then(()=>scanner(query)).then(index=>{current=index;return index;}).finally(()=>scans.delete(query));
    scans.set(query,result);tail=result.catch(()=>{});
    return result;
  };
  async function renderedBundle(model,providerPath='unknown',nativeDigests=new Set()){
    const lookup=new Map(model.entities.map(e=>[e.id,e]));
    const entries=model.active.map(id=>lookup.get(id)).filter(Boolean);
    const id=model.source.conversationId;
    const [legacy,observations]=model.source.provider==='chatgpt'?await Promise.all([listRenderedEvidence(directory,id),listRenderedObservations(directory,id)]):[[],[]];
    return projectArchiveEvidence(entries,{known:model.entities,legacy,observations,providerPath,nativeDigests});
  }
  async function renderedRecovery(model,providerPath='unknown',nativeDigests=new Set()){
    const {legacy,observations,excerpts,completeness}=await renderedBundle(model,providerPath,nativeDigests);
    return {legacy,excerpts,completeness,count:observations.length,latest:observations.at(-1)??null};
  }
  function project(index,group,mode='view'){
    const work=projectionTail.then(async()=>{
      const ordered=[...group.snapshots].sort((a,b)=>Date.parse(a.exportedAt)-Date.parse(b.exportedAt)||a.digest.localeCompare(b.digest));
      const keys=ordered.map(s=>JSON.stringify([s.digest,s.exportedAt]));
      const identity=JSON.stringify(group.source);
      const reusable=cached?.identity===identity&&cached.keys.length<=keys.length&&cached.keys.every((key,i)=>key===keys[i]);
      const materialize=async(projection,body)=>{
        if(mode==='view')return body;
        const model=projection.value();
        const nativeDigests=projection.nativeDigests();
        const providerPath=mergedPathCoverage(model,ordered.filter(s=>nativeDigests.has(s.digest)));
        if(mode==='recovery')return JSON.stringify(await renderedRecovery(model,providerPath,nativeDigests));
        return serializeMergedExport(model,ordered,keys=>readMessagePayloads(index.root,keys),{renderedEvidence:await renderedBundle(model,providerPath,nativeDigests)});
      };
      if(reusable&&cached.keys.length===keys.length)return materialize(cached.projection,cached.body);
      const projection=reusable?cached.projection:createConversationProjection();
      const offset=reusable?cached.keys.length:0;
      cached=null;
      for(const {digest} of ordered.slice(offset)){
        const archive=await getObservation(index.root,digest,{preview:true});
        if(!archive)throw new Error('Archive changed');
        projection.append({digest,snapshot:archive.snapshot,keys:archive.keys});
      }
      const model=projection.value();
      const historyCoverage={activePath:mergedPathCoverage(model,ordered),revisions:model.paths.some(p=>p.label.startsWith('Revision '))?'partial':'not-loaded',assets:'unavailable'};
      const body=JSON.stringify({...model,historyCoverage});
      if(Buffer.byteLength(body)>128*1024*1024)throw new ProjectionLimit('Conversation exceeds merge budget');
      if(Buffer.byteLength(body)<=32*1024*1024)cached={identity,keys,projection,body};
      return materialize(projection,body);
    });
    projectionTail=work.catch(()=>{});
    return work;
  }
  const server=createServer(async(req,res)=>{
    const host='127.0.0.1:'+server.address().port;
    const send=(code,type,data,extra={})=>{
      res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        'Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer',...extra});
      res.end(data);
    };
    if(req.headers.host!==host||(req.headers.origin&&req.headers.origin!=='http://'+host)||
      req.headers['sec-fetch-site']==='cross-site')return send(403,'text/plain','Forbidden');
    if(!req.url?.startsWith('/')||req.url.startsWith('//'))return send(405,'text/plain','Method not allowed');
    try{
      const url=new URL(req.url,'http://'+host);
      if(url.origin!=='http://'+host)return send(403,'text/plain','Forbidden');
      const upload=req.method==='POST'&&url.pathname==='/api/attachment';
      const organization=req.method==='POST'&&url.pathname==='/api/organization';
      const adopt=req.method==='POST'&&url.pathname==='/api/adopt-attachment';
      if(req.method!=='GET'&&!upload&&!organization&&!adopt)return send(405,'text/plain','Method not allowed');
      if((organization||adopt)&&(req.headers.origin!=='http://'+host||req.headers['x-transcript-operation']!=='1'||req.headers['content-type']!=='application/json'))return send(403,'text/plain','Forbidden');
      if(url.pathname==='/api/organization'){
        if(organization){
          try{return send(200,'application/json',JSON.stringify(await setOrganization(directory,await readJSON(req))));}
          catch{return send(400,'text/plain','Organization update rejected');}
        }
        return send(200,'application/json',JSON.stringify(await getOrganization(directory)));
      }
      if(upload&&(req.headers.origin!=='http://'+host||req.headers['x-transcript-attachment']!=='1'||req.headers['content-type']!=='application/octet-stream'))return send(403,'text/plain','Forbidden');
      if(url.pathname==='/')return send(200,'text/html; charset=utf-8',html);
      if(url.pathname==='/viewer.js')return send(200,'text/javascript; charset=utf-8',js);
      if(url.pathname==='/viewer.css')return send(200,'text/css; charset=utf-8',css);
      if(url.pathname==='/design-system.css')return send(200,'text/css; charset=utf-8',design.stylesheet);
      if(design.fonts.has(url.pathname))return send(200,'font/woff2',await readFile(design.fonts.get(url.pathname)));
      if(url.pathname==='/api/events'&&req.method==='GET')return broker.subscribe(res);
      if(url.pathname==='/api/search-status')return send(200,'application/json',JSON.stringify({pending:await searchIndexStatus(directory)}));
      if(url.pathname==='/api/storage')return send(200,'application/json',JSON.stringify(await archiveUsage(directory)));
      if(url.pathname==='/api/list'){
        const query=url.searchParams.get('q')??'';
        if(query.length>256)return send(400,'text/plain','Query too long');
        const generation=await archiveGeneration(directory);
        if(!query&&url.searchParams.get('since')===generation)return send(200,'application/json',JSON.stringify({generation,unchanged:true}));
        const index=await reconcile(query);
        return send(200,'application/json',JSON.stringify({generation,groups:index.groups,invalidFiles:index.invalidFiles,renderedConversations:await listRenderedOnlyConversations(directory,query)}));
      }
      if(url.pathname==='/api/message'){
        const digest=url.searchParams.get('id')??'',message=url.searchParams.get('message')??'';
        if(!/^[a-f0-9]{64}$/.test(digest)||!/^m[0-9]+$/.test(message))return send(404,'text/plain','Not found');
        const value=await getMessage(directory,digest,message);
        return value?send(200,'application/json',JSON.stringify(value)):send(404,'text/plain','Not found');
      }
      if(url.pathname==='/api/message-search'){
        const query=url.searchParams.get('q')??'';
        if(query.length>256)return send(400,'text/plain','Query too long');
        return send(200,'application/json',JSON.stringify(await searchMessageKeys(directory,query)));
      }
      if(url.pathname==='/api/rendered-evidence'){
        const id=url.searchParams.get('id')??'';
        if(!/^[0-9a-f-]{36}$/i.test(id))return send(404,'text/plain','Not found');
        return send(200,'application/json',JSON.stringify(await listRenderedEvidence(directory,id)));
      }
      if(url.pathname==='/api/rendered-observations'||url.pathname==='/api/rendered-recovery'){
        const id=url.searchParams.get('id')??'';
        if(!/^[0-9a-f-]{36}$/i.test(id))return send(404,'text/plain','Not found');
        if(url.pathname==='/api/rendered-observations')return send(200,'application/json',JSON.stringify(await listRenderedObservations(directory,id)));
        const index=await scanner('',{provider:'chatgpt',conversationId:id}),group=index.groups[0];
        try{
          const body=group?await project(index,group,'recovery'):JSON.stringify(await renderedRecovery({source:{provider:'chatgpt',conversationId:id},active:[],entities:[]}));
          return send(200,'application/json',body);
        }catch(error){if(error instanceof ProjectionLimit)return send(413,'text/plain','Conversation exceeds merge budget');throw error;}
      }
      if(url.pathname==='/api/presentation'){
        const digest=url.searchParams.get('id')??'',message=url.searchParams.get('message')??'',part=url.searchParams.get('part')??'';
        if(!/^[a-f0-9]{64}$/.test(digest)||!/^m[0-9]+$/.test(message)||!/^\d{1,4}$/.test(part))return send(404,'text/plain','Not found');
        const refs=await presentationContext(directory,digest,message,Number(part));if(!refs)return send(404,'text/plain','Not found');
        const result=[];
        for(const {block,reference} of refs){const artifact=await loadPresentation(directory,reference);if(artifact)result.push({block,artifact});}
        return send(200,'application/json',JSON.stringify(result));
      }
      if(url.pathname==='/api/archive'){
        const digest=url.searchParams.get('id')??'';
        if(!/^[a-f0-9]{64}$/.test(digest))return send(404,'text/plain','Not found');
        let archive=await loadArchive(current??await reconcile(),digest);
        if(!archive)archive=await loadArchive(await reconcile(),digest);
        return archive?send(200,'application/json',archive.bytes):send(404,'text/plain','Not found');
      }
      if(['/api/attachment','/api/attachment-status','/api/download-candidates','/api/adopt-attachment'].includes(url.pathname)){
        const digest=url.searchParams.get('id')??'',message=url.searchParams.get('message')??'',part=url.searchParams.get('part')??'';
        if(!/^[a-f0-9]{64}$/.test(digest)||!/^m[0-9]+$/.test(message)||!/^\d+$/.test(part))return send(404,'text/plain','Not found');
        const archive=await getObservation(directory,digest,{preview:true});
        const reference=archive&&attachmentReference(archive.snapshot,message,Number(part));
        if(url.pathname==='/api/attachment-status')return send(200,'application/json',JSON.stringify(await attachmentInfo(directory,reference)));
        if(url.pathname==='/api/download-candidates'){
          if(!reference)return send(404,'text/plain','Attachment reference not found');
          return send(200,'application/json',JSON.stringify(await findDownloadCandidates(directory,reference)));
        }
        if(url.pathname==='/api/adopt-attachment'){
          if(!adopt||!reference)return send(404,'text/plain','Attachment reference not found');
          if(uploadActive)return send(429,'text/plain','Another attachment is being archived; retry');
          uploadActive=true;
          try{return send(200,'application/json',JSON.stringify(await adoptDownload(directory,reference,await readJSON(req))));}
          catch{return send(409,'text/plain','Download changed, conflicts with an existing association, or cannot be adopted');}
          finally{uploadActive=false;}
        }
        if(upload){
          if(!reference)return send(404,'text/plain','Attachment reference not found');
          const cap=64*1024*1024,declared=Number(req.headers['content-length']);
          if(!Number.isSafeInteger(declared)||declared<0||declared>cap)return send(413,'text/plain','Invalid attachment length (64 MiB limit)');
          if(reference.size!==null&&declared!==reference.size)return send(400,'text/plain','Attachment size differs from observed metadata');
          if(uploadActive)return send(429,'text/plain','Another attachment is being archived; retry');
          uploadActive=true;
          try{
            const bytes=Buffer.alloc(declared);let length=0;
            for await(const chunk of req){if(length+chunk.length>declared)return send(413,'text/plain','Attachment too large');chunk.copy(bytes,length);length+=chunk.length;}
            if(length!==declared)return send(400,'text/plain','Incomplete attachment');
            return send(200,'application/json',JSON.stringify(await attachBytes(directory,reference,bytes)));
          }catch(error){return send(409,'text/plain','Could not associate attachment: '+(error.message==='Attachment association conflict'?'conflicting file':error.message==='Attachment storage budget exceeded'?'attachment storage budget exceeded':'storage rejected file'));}
          finally{uploadActive=false;}
        }
        const bytes=reference&&await loadAttachment(directory,reference);
        if(!bytes)return send(404,'text/plain','Attachment bytes not archived');
        const type=url.searchParams.get('view')==='1'&&inlineType(reference.mime);
        return send(200,type||'application/octet-stream',bytes,{'Content-Disposition':type?'inline':'attachment'});
      }
      if(['/api/conversation','/api/conversation/export'].includes(url.pathname)){
        const provider=url.searchParams.get('provider'),id=url.searchParams.get('id');
        if(!provider||!id)return send(404,'text/plain','Not found');
        const index=await scanner('',{provider,conversationId:id});
        const group=index.groups[0];
        const download=url.pathname==='/api/conversation/export';
        try{
          if(!group){
            if(!download||provider!=='chatgpt'||!/^[0-9a-f-]{36}$/i.test(id))return send(404,'text/plain','Not found');
            const model={source:{provider,conversationId:id},title:'Rendered conversation',active:[],entities:[],paths:[]};
            const evidence=await renderedBundle(model);
            if(!evidence.observations.length)return send(404,'text/plain','Not found');
            model.title=evidence.observations.at(-1).title||model.title;
            const body=await serializeMergedExport(model,[],async function*(){},{renderedEvidence:evidence});
            return send(200,'application/json',body,{'Content-Disposition':'attachment; filename="conversation-merged.json"'});
          }
          const body=await project(index,group,download?'export':'view');
          return send(200,'application/json',body,download?{'Content-Disposition':'attachment; filename="conversation-merged.json"'}:{});
        }catch(error){
          if(error instanceof ProjectionLimit)return send(413,'text/plain',download?'Merged JSON exceeds export budget; no partial file was produced':'Conversation exceeds merge budget; select an original archive');
          throw error;
        }
      }
      return send(404,'text/plain','Not found');
    }catch(error){if(error instanceof SearchIndexBuilding)return send(503,'text/plain',error.message);return send(500,'text/plain','Archive unavailable or changed; refresh the list');}
  });
  server.on('close',()=>broker.close());
  server.requestTimeout=60000;
  server.headersTimeout=10000;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  if(await searchIndexStatus(directory)){
    const worker=new Worker(new URL('./index-worker.mjs',import.meta.url),{workerData:directory});
    worker.on('message',message=>progress?.(message));
    worker.on('error',error=>console.error('Search index rebuild failed:',error.message));
    server.on('close',()=>{void worker.terminate();});
  }
  return server;
}
