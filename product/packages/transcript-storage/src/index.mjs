import {open,mkdir,link,unlink,realpath,lstat,readdir} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,relative,isAbsolute} from 'node:path';
import {randomUUID} from 'node:crypto';
import {parseSnapshot,semanticDigest,validateSnapshot} from '../../transcript-core/src/index.mjs';

const MAX_BYTES=64*1024*1024;
const within=(root,path)=>{
  const rel=relative(root,path);
  return rel!=='..'&&!rel.startsWith('../')&&!rel.startsWith('..\\')&&!isAbsolute(rel);
};
async function readSnapshot(root,path){
  const resolved=await realpath(path);
  if(!within(root,resolved)||resolved!==path)throw new Error('Path outside archive or symlink');
  const file=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try{
    const stat=await file.stat(),current=await lstat(path);
    if(!stat.isFile()||stat.dev!==current.dev||stat.ino!==current.ino||current.isSymbolicLink()||
      await realpath(path)!==path||stat.size>MAX_BYTES)throw new Error('Invalid archive file');
    const buffer=Buffer.alloc(stat.size+1);
    let offset=0;
    while(offset<buffer.length){
      const {bytesRead}=await file.read(buffer,offset,buffer.length-offset,offset);
      if(!bytesRead)break;
      offset+=bytesRead;
    }
    const after=await file.stat();
    if(offset!==stat.size||after.size!==stat.size||after.mtimeMs!==stat.mtimeMs)
      throw new Error('Archive changed during read');
    return parseSnapshot(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,offset)));
  }finally{await file.close();}
}
export async function writeSnapshot(directory,snapshot){
  validateSnapshot(snapshot);
  const bytes=Buffer.from(JSON.stringify(snapshot));
  if(bytes.length>MAX_BYTES)throw new Error('Snapshot too large');
  await mkdir(directory,{recursive:true,mode:0o700});
  const root=await realpath(directory),digest=await semanticDigest(snapshot);
  const target=join(root,digest+'.json'),temp=join(root,'.'+randomUUID()+'.tmp');
  const file=await open(temp,'wx',0o600);
  try{
    try{await file.writeFile(bytes);await file.sync();}finally{await file.close();}
    try{await link(temp,target);}
    catch(error){
      if(error.code!=='EEXIST')throw error;
      const existing=await readSnapshot(root,target);
      if(await semanticDigest(existing)!==digest)throw new Error('Existing digest filename has different contents');
      return {path:target,digest,created:false};
    }
    const dir=await open(root,'r');
    try{await dir.sync();}finally{await dir.close();}
    return {path:target,digest,created:true};
  }finally{await unlink(temp).catch(()=>{});}
}
async function* walk(root,directory,onError){
  try{
    if(!within(root,directory)||await realpath(directory)!==directory)return;
    for(const entry of await readdir(directory,{withFileTypes:true})){
      const path=join(directory,entry.name);
      if(entry.isSymbolicLink())continue;
      if(entry.isDirectory())yield* walk(root,path,onError);
      else if(entry.isFile()&&entry.name.endsWith('.json'))yield path;
    }
  }catch{onError();}
}
const orderTime=s=>s.updatedAt??s.createdAt??s.exportedAt;
export async function scanArchive(directory,query=''){
  const root=await realpath(directory),byDigest=new Map();
  let invalidFiles=0;
  const needle=query.toLowerCase();
  for await(const path of walk(root,root,()=>invalidFiles++)){
    try{
      const s=await readSnapshot(root,path),digest=await semanticDigest(s),old=byDigest.get(digest);
      if(old&&(Date.parse(old.exportedAt)>Date.parse(s.exportedAt)||
        old.exportedAt===s.exportedAt&&old.path<=path))continue;
      const match=!needle||s.title.toLowerCase().includes(needle)||
        Object.values(s.messages).some(m=>m.parts.some(p=>p.text.toLowerCase().includes(needle)));
      byDigest.set(digest,{digest,path,source:s.source,title:s.title,createdAt:s.createdAt,
        updatedAt:s.updatedAt,exportedAt:s.exportedAt,coverage:s.coverage,match});
    }catch{invalidFiles++;}
  }
  const groups=new Map(),sorted=[...byDigest.values()].sort((a,b)=>Date.parse(orderTime(b))-Date.parse(orderTime(a))||a.digest.localeCompare(b.digest));
  for(const entry of sorted){
    if(!entry.match)continue;
    const key=JSON.stringify([entry.source.provider,entry.source.conversationId]);
    if(!groups.has(key))groups.set(key,{source:entry.source,snapshots:[]});
    const {path,match,...summary}=entry;
    groups.get(key).snapshots.push({...summary,sortTime:orderTime(entry),
      sortSource:entry.updatedAt?'updatedAt':entry.createdAt?'createdAt':'exportedAt'});
  }
  return {root,byDigest,groups:[...groups.values()],invalidFiles};
}
export async function loadSnapshot(index,digest){
  if(!/^[a-f0-9]{64}$/.test(digest))return null;
  const entry=index.byDigest.get(digest);
  if(!entry)return null;
  const snapshot=await readSnapshot(index.root,entry.path);
  return await semanticDigest(snapshot)===digest?snapshot:null;
}
