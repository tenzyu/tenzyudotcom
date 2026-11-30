import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {createArchiveScanner,loadSnapshot} from '../../../packages/transcript-storage/src/index.mjs';
const html=await readFile(new URL('./viewer.html',import.meta.url),'utf8');
const js=await readFile(new URL('./viewer.js',import.meta.url),'utf8');
const css=await readFile(new URL('./viewer.css',import.meta.url),'utf8');

export async function startViewer(directory,port=0){
  let current,tail=Promise.resolve();
  const scanner=createArchiveScanner(directory),scans=new Map();
  const reconcile=(query='')=>{
    if(scans.has(query))return scans.get(query);
    const result=tail.then(()=>scanner(query)).then(index=>{current=index;return index;}).finally(()=>scans.delete(query));
    scans.set(query,result);tail=result.catch(()=>{});
    return result;
  };
  const server=createServer(async(req,res)=>{
    const host='127.0.0.1:'+server.address().port;
    const send=(code,type,data)=>{
      res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        'Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer'});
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
      if(url.pathname==='/api/snapshot'){
        const snapshot=await loadSnapshot(current??await reconcile(),url.searchParams.get('id')??'');
        return snapshot?send(200,'application/json',JSON.stringify(snapshot)):send(404,'text/plain','Not found');
      }
      return send(404,'text/plain','Not found');
    }catch{return send(500,'text/plain','Archive unavailable or changed; refresh the list');}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  return server;
}
