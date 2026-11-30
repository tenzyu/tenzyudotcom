import {createServer} from 'node:http';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createConversationProjection,ProjectionLimit} from './conversation.mjs';
import {attachmentReference,loadAttachment} from '../../../packages/transcript-storage/src/attachments.mjs';
import {createArchiveScanner,loadArchive} from '../../../packages/transcript-storage/src/index.mjs';
const html=await readFile(new URL('./viewer.html',import.meta.url),'utf8');
let bundled;
async function bundle(){
  const dir=await mkdtemp(join(tmpdir(),'transcript-viewer-'));
  try{
    const out=join(dir,'viewer.js');
    await promisify(execFile)('bun',['build',fileURLToPath(new URL('./viewer.js',import.meta.url)),'--target=browser','--format=esm','--outfile='+out],{timeout:30000});
    return await readFile(out);
  }finally{await rm(dir,{recursive:true,force:true});}
}
const css=await readFile(new URL('./viewer.css',import.meta.url),'utf8');

export async function startViewer(directory,port=0){
  const js=await (bundled??=bundle().catch(error=>{bundled=null;throw error;}));
  let current,tail=Promise.resolve(),cached=null,projectionTail=Promise.resolve();
  const scanner=createArchiveScanner(directory),scans=new Map();
  const reconcile=(query='')=>{
    if(scans.has(query))return scans.get(query);
    const result=tail.then(()=>scanner(query)).then(index=>{current=index;return index;}).finally(()=>scans.delete(query));
    scans.set(query,result);tail=result.catch(()=>{});
    return result;
  };
  function project(index,group){
    const work=projectionTail.then(async()=>{
      const ordered=[...group.snapshots].sort((a,b)=>Date.parse(a.exportedAt)-Date.parse(b.exportedAt)||a.digest.localeCompare(b.digest));
      const keys=ordered.map(s=>JSON.stringify([s.digest,s.exportedAt]));
      const identity=JSON.stringify(group.source);
      const reusable=cached?.identity===identity&&cached.keys.length<=keys.length&&cached.keys.every((key,i)=>key===keys[i]);
      if(reusable&&cached.keys.length===keys.length)return cached.body;
      const projection=reusable?cached.projection:createConversationProjection();
      const offset=reusable?cached.keys.length:0;
      cached=null;
      for(const {digest} of ordered.slice(offset)){
        const archive=await loadArchive(index,digest);
        if(!archive)throw new Error('Archive changed');
        projection.append({digest,snapshot:archive.snapshot});
      }
      const body=JSON.stringify(projection.value());
      if(Buffer.byteLength(body)>128*1024*1024)throw new ProjectionLimit('Conversation exceeds merge budget');
      if(Buffer.byteLength(body)<=32*1024*1024)cached={identity,keys,projection,body};
      return body;
    });
    projectionTail=work.catch(()=>{});
    return work;
  }
  const server=createServer(async(req,res)=>{
    const host='127.0.0.1:'+server.address().port;
    const send=(code,type,data,extra={})=>{
      res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        'Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer',...extra});
      res.end(data);
    };
    if(req.headers.host!==host||(req.headers.origin&&req.headers.origin!=='http://'+host)||
      req.headers['sec-fetch-site']==='cross-site')return send(403,'text/plain','Forbidden');
    if(req.method!=='GET'||!req.url?.startsWith('/')||req.url.startsWith('//'))return send(405,'text/plain','Method not allowed');
    try{
      const url=new URL(req.url,'http://'+host);
      if(url.origin!=='http://'+host)return send(403,'text/plain','Forbidden');
      if(url.pathname==='/')return send(200,'text/html; charset=utf-8',html);
      if(url.pathname==='/viewer.js')return send(200,'text/javascript; charset=utf-8',js);
      if(url.pathname==='/viewer.css')return send(200,'text/css; charset=utf-8',css);
      if(url.pathname==='/api/list'){
        const query=url.searchParams.get('q')??'';
        if(query.length>256)return send(400,'text/plain','Query too long');
        const index=await reconcile(query);
        return send(200,'application/json',JSON.stringify({groups:index.groups,invalidFiles:index.invalidFiles}));
      }
      if(url.pathname==='/api/archive'){
        const digest=url.searchParams.get('id')??'';
        if(!/^[a-f0-9]{64}$/.test(digest))return send(404,'text/plain','Not found');
        let archive=await loadArchive(current??await reconcile(),digest);
        if(!archive)archive=await loadArchive(await reconcile(),digest);
        return archive?send(200,'application/json',archive.bytes):send(404,'text/plain','Not found');
      }
      if(url.pathname==='/api/attachment'){
        const digest=url.searchParams.get('id')??'',message=url.searchParams.get('message')??'',part=url.searchParams.get('part')??'';
        if(!/^[a-f0-9]{64}$/.test(digest)||!/^m[0-9]+$/.test(message)||!/^\d+$/.test(part))return send(404,'text/plain','Not found');
        const archive=await loadArchive(await reconcile(),digest);
        const reference=archive&&attachmentReference(archive.snapshot,message,Number(part));
        const bytes=reference&&await loadAttachment(directory,reference);
        if(!bytes)return send(404,'text/plain','Attachment bytes not archived');
        return send(200,'application/octet-stream',bytes,{'Content-Disposition':'attachment'});
      }
      if(url.pathname==='/api/conversation'){
        const provider=url.searchParams.get('provider'),id=url.searchParams.get('id');
        const index=await reconcile();
        const group=index.groups.find(g=>g.source.provider===provider&&g.source.conversationId===id);
        if(!group)return send(404,'text/plain','Not found');
        try{return send(200,'application/json',await project(index,group));}
        catch(error){
          if(error instanceof ProjectionLimit)return send(413,'text/plain','Conversation exceeds merge budget; select an original archive');
          throw error;
        }
      }
      return send(404,'text/plain','Not found');
    }catch{return send(500,'text/plain','Archive unavailable or changed; refresh the list');}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  return server;
}
