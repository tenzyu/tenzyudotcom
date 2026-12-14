import {createServer} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {writeObservation,initializeArchive} from '../../../packages/transcript-storage/src/index.mjs';
import {parseSnapshot} from '../../../packages/transcript-core/src/index.mjs';
import {getObservation,reservePrefetch,PREFETCH_MAX_BYTES} from '../../../packages/transcript-storage/src/archive-db.mjs';
import {presentationContext,storePresentation,presentationInfo} from '../../../packages/transcript-storage/src/presentation-store.mjs';
import {putRenderedEvidence} from '../../../packages/transcript-storage/src/rendered-evidence.mjs';
import {EVIDENCE_MAX_BYTES} from '../../../packages/transcript-core/src/rendered-evidence.mjs';
import {ARTIFACT_MAX_BYTES} from '../../../packages/transcript-core/src/presentation-artifact.mjs';
import {putLiveFrame,LIVE_BYTES} from '../../../packages/transcript-storage/src/live.mjs';
import {attachmentReference,attachBytes,loadAttachment} from '../../../packages/transcript-storage/src/attachments.mjs';

const MAX=32*1024*1024;
export async function startReceiver({directory,token,port=17383,listenFd=null,idleMs=0}){
  if(!Number.isSafeInteger(idleMs)||idleMs<0||idleMs>2147483647)throw new Error('Invalid idle timeout');
  if(listenFd!==null&&(!Number.isSafeInteger(listenFd)||listenFd<3))throw new Error('Invalid listener FD');
  if(!/^[a-f0-9]{64}$/.test(token))throw new Error('Invalid receiver token');
  await initializeArchive(directory);
  const expected=Buffer.from('Bearer '+token);
  let boundPort;
  const handle=async(req,res)=>{
    function send(code,value){
      res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Connection':'close'});
      res.end(JSON.stringify(value));
    }
    const host='127.0.0.1:'+boundPort;
    const actual=Buffer.from(req.headers.authorization??'');
    if(req.headers.host!==host||actual.length!==expected.length||!timingSafeEqual(actual,expected)){
      return send(403,{ok:false,error:'Forbidden'});
    }
    let url;try{if(!req.url?.startsWith('/')||req.url.startsWith('//'))throw Error('Invalid URL');url=new URL(req.url,'http://'+host);}catch{return send(400,{ok:false,error:'Invalid URL'});}
    if(url.origin!=='http://'+host)return send(403,{ok:false,error:'Forbidden'});
    if(req.method==='POST'&&url.pathname==='/v1/live'){
      if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{ok:false,error:'Unsupported content type'});
      const chunks=[];let length=0;
      try{
        for await(const chunk of req){length+=chunk.length;if(length>LIVE_BYTES+2048){req.destroy();return;}chunks.push(chunk);}
        const frame=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,length)));
        const receipt=await putLiveFrame(directory,frame);return send(200,{ok:true,...receipt});
      }catch{if(!res.destroyed)return send(400,{ok:false,error:'Live frame rejected'});return;}
    }
    if(req.method==='POST'&&url.pathname==='/v1/rendered-evidence'){
      if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{ok:false,error:'Unsupported content type'});
      let length=0;const chunks=[];
      try{
        for await(const chunk of req){length+=chunk.length;if(length>EVIDENCE_MAX_BYTES){req.destroy();return;}chunks.push(chunk);}
        const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,length)));
        return send(200,{ok:true,...await putRenderedEvidence(directory,value)});
      }catch(e){if(!res.destroyed)return send(409,{ok:false,error:'Rendered evidence rejected'});return;}
    }
    if(url.pathname==='/v1/presentation'&&['GET','POST'].includes(req.method)){
      const digest=url.searchParams.get('id')??'',message=url.searchParams.get('message')??'',part=url.searchParams.get('part')??'',block=url.searchParams.get('block')??'';
      if(!/^[a-f0-9]{64}$/.test(digest)||!/^m[0-9]+$/.test(message)||!/^\d{1,4}$/.test(part)||!/^\d{1,5}$/.test(block))return send(404,{ok:false,error:'Presentation reference not found'});
      try{
        const refs=await presentationContext(directory,digest,message,Number(part)),reference=refs?.find(r=>r.block===Number(block))?.reference;
        if(!reference)return send(404,{ok:false,error:'Presentation reference not found'});
        if(req.method==='GET')return send(200,{ok:true,...await presentationInfo(directory,reference)});
        if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{ok:false,error:'Unsupported content type'});
        let length=0;const chunks=[];
        for await(const chunk of req){length+=chunk.length;if(length>ARTIFACT_MAX_BYTES){req.destroy();return;}chunks.push(chunk);}
        await storePresentation(directory,reference,JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,length))));
        return send(200,{ok:true,archived:true});
      }catch(e){if(!res.destroyed)return send(409,{ok:false,error:'Presentation rejected'});return;}
    }
    if(url.pathname==='/v1/attachments'&&['GET','POST'].includes(req.method)){
      const digest=url.searchParams.get('id')??'',message=url.searchParams.get('message')??'',part=url.searchParams.get('part')??'';
      if(!/^[a-f0-9]{64}$/.test(digest)||!/^m[0-9]+$/.test(message)||!/^\d+$/.test(part))return send(404,{ok:false,error:'Attachment reference not found'});
      try{
        // The observation is authoritative. A client may not invent an attachment reference.
        const archive=await getObservation(directory,digest,{preview:true});
        const reference=archive?.snapshot.source.provider==='chatgpt'&&attachmentReference(archive.snapshot,message,Number(part));
        if(!reference||reference.size===null||reference.size>PREFETCH_MAX_BYTES)return send(404,{ok:false,error:'Attachment is not eligible for prefetch'});
        if(await loadAttachment(directory,reference))return send(200,{ok:true,archived:true});
        if(req.method==='GET')return send(200,{ok:true,archived:false});
        const declared=Number(req.headers['content-length']);
        if(req.headers['content-type']!=='application/octet-stream'||declared!==reference.size||declared>PREFETCH_MAX_BYTES)return send(400,{ok:false,error:'Invalid attachment length'});
        let size=0;const chunks=[];
        for await(const chunk of req){size+=chunk.length;if(size>declared){req.destroy();return;}chunks.push(chunk);}
        if(size!==declared)return send(400,{ok:false,error:'Incomplete attachment'});
        await reservePrefetch(directory,reference);
        await attachBytes(directory,reference,Buffer.concat(chunks,size));
        return send(200,{ok:true,archived:true});
      }catch(e){if(!res.destroyed)return send(409,{ok:false,error:'Attachment prefetch rejected'});return;}
    }
    if(req.method!=='POST'||req.url!=='/v1/snapshots')return send(405,{ok:false,error:'Method not allowed'});
    if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{ok:false,error:'Unsupported content type'});
    if(Number(req.headers['content-length'])>MAX)return send(413,{ok:false,error:'Snapshot too large'});
    let size=0;const chunks=[];
    try{
      for await(const chunk of req){
        size+=chunk.length;
        if(size>MAX){req.destroy();return;}
        chunks.push(chunk);
      }
      let snapshot;
      try{snapshot=parseSnapshot(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size)));}
      catch{return send(400,{ok:false,error:'Invalid snapshot'});}
      if(snapshot.source.provider!=='chatgpt')return send(400,{ok:false,error:'Unsupported provider'});
      const {digest,created}=await writeObservation(directory,snapshot);
      return send(200,{ok:true,digest,created});
    }catch{if(!res.destroyed)send(500,{ok:false,error:'Archive write failed'});}
  };
  // Track asynchronous handler completion independently of socket close: a
  // disconnected client may still have a durable SQLite/CAS write in flight.
  const sockets=new Set();
  let active=0,idleTimer=null,draining=false,drainResolve;
  const drained=new Promise(resolve=>{drainResolve=resolve;});
  const clearIdle=()=>{clearTimeout(idleTimer);idleTimer=null;};
  let listenerClosed=false;
  function finishDrain(){if(draining&&listenerClosed&&active===0)drainResolve();}
  function drain(){
    if(!draining){
      draining=true;
      clearIdle();
      server.close(()=>{listenerClosed=true;finishDrain();});
    }
    return drained;
  }
  function scheduleIdle(){
    clearIdle();
    if(!idleMs||draining||!server.listening||active||sockets.size)return;
    idleTimer=setTimeout(()=>{if(!active&&!sockets.size)void drain();},idleMs);
  }
  const server=createServer((req,res)=>{
    active++;clearIdle();
    void (async()=>{
      try{await handle(req,res);}
      catch{if(!res.destroyed&&!res.headersSent){res.writeHead(500,{'Connection':'close'});res.end();}else if(!res.destroyed)res.destroy();}
      finally{active--;finishDrain();scheduleIdle();}
    })();
  });
  server.on('connection',socket=>{
    sockets.add(socket);clearIdle();
    socket.once('close',()=>{sockets.delete(socket);scheduleIdle();});
  });
  server.once('close',clearIdle);
  server.requestTimeout=30000;
  server.headersTimeout=10000;
  server.maxConnections=16;
  await new Promise((resolve,reject)=>{
    const error=e=>reject(e);
    server.once('error',error);
    const ready=()=>{server.off('error',error);resolve();};
    if(listenFd===null)server.listen(port,'127.0.0.1',ready);
    else server.listen({fd:listenFd},ready);
  });
  const address=server.address();
  if(address?.address!=='127.0.0.1'||(port!==0&&address.port!==port)){
    await drain();
    throw new Error('Receiver listener must be the expected IPv4 loopback endpoint');
  }
  boundPort=address.port;
  // Explicit stop is graceful even if a client disconnected mid-write.
  server.drainReceiver=drain;
  server.receiverDrained=drained;
  scheduleIdle();
  return server;
}
