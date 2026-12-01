import {createServer} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {writeObservation,initializeArchive} from '../../../packages/transcript-storage/src/index.mjs';
import {parseSnapshot} from '../../../packages/transcript-core/src/index.mjs';

const MAX=32*1024*1024;
export async function startReceiver({directory,token,port=17383}){
  if(!/^[a-f0-9]{64}$/.test(token))throw new Error('Invalid receiver token');
  await initializeArchive(directory);
  const expected=Buffer.from('Bearer '+token);
  const server=createServer(async(req,res)=>{
    function send(code,value){
      res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Connection':'close'});
      res.end(JSON.stringify(value));
    }
    const host='127.0.0.1:'+server.address().port;
    const actual=Buffer.from(req.headers.authorization??'');
    if(req.headers.host!==host||actual.length!==expected.length||!timingSafeEqual(actual,expected)){
      return send(403,{ok:false,error:'Forbidden'});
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
  });
  server.requestTimeout=30000;
  server.headersTimeout=10000;
  server.maxConnections=16;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  return server;
}
