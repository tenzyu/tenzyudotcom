import {open,mkdir,link,unlink,realpath,lstat,readdir,rename} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,relative,isAbsolute} from 'node:path';
import {randomUUID} from 'node:crypto';
import {parseSnapshot,semanticDigest,validateSnapshot} from '../../transcript-core/src/index.mjs';

import {listObservations,getObservation,writeObservation,openStore} from './archive-db.mjs';
export {writeObservation};

const MAX_BYTES=64*1024*1024;
const within=(root,path)=>{
  const rel=relative(root,path);
  return rel!=='..'&&!rel.startsWith('../')&&!rel.startsWith('..\\')&&!isAbsolute(rel);
};
async function readArchive(root,path){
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
    const bytes=buffer.subarray(0,offset);
    return {bytes,snapshot:parseSnapshot(new TextDecoder('utf-8',{fatal:true}).decode(bytes))};
  }finally{await file.close();}
}
export async function writeSnapshot(directory,snapshot){
  validateSnapshot(snapshot);
  const bytes=Buffer.from(JSON.stringify(snapshot));
  if(bytes.length>MAX_BYTES)throw new Error('Snapshot too large');
  await mkdir(directory,{recursive:true,mode:0o700});
  const root=await realpath(directory),digest=await semanticDigest(snapshot);
  const target=join(root,digest+'.json'),temp=join(root,'.'+randomUUID()+'.tmp');
  async function syncDirectory(){
    const dir=await open(root,'r');
    try{await dir.sync();}finally{await dir.close();}
  }
  async function existing(){
    try{await lstat(target);}catch(error){if(error.code==='ENOENT')return null;throw error;}
    const {snapshot:old}=await readArchive(root,target);
    if(await semanticDigest(old)!==digest)throw new Error('Existing digest filename has different contents');
    // A concurrent writer may have linked the file but not yet synced the directory.
    await syncDirectory();
    return {path:target,digest,created:false};
  }
  const duplicate=await existing();
  if(duplicate)return duplicate;
  const file=await open(temp,'wx',0o600);
  try{
    try{await file.writeFile(bytes);await file.sync();}finally{await file.close();}
    try{await link(temp,target);}
    catch(error){
      if(error.code!=='EEXIST')throw error;
      const duplicate=await existing();
      if(!duplicate)throw new Error('Archive changed during write');
      return duplicate;
    }
    await syncDirectory();
    return {path:target,digest,created:true};
  }finally{await unlink(temp).catch(()=>{});}
}
async function* walk(root,directory,onError){
  try{
    if(!within(root,directory)||await realpath(directory)!==directory)return;
    for(const entry of await readdir(directory,{withFileTypes:true})){
      const path=join(directory,entry.name);
      if(entry.isSymbolicLink()||entry.name==='.assets')continue;
      if(entry.isDirectory())yield* walk(root,path,onError);
      else if(entry.isFile()&&entry.name.endsWith('.json'))yield path;
    }
  }catch{onError();}
}
const orderTime=s=>s.updatedAt??s.createdAt??s.exportedAt;
const fingerprint=stat=>[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');

// Rebuildable materialized view. Reconcile file identity without rereading unchanged JSON.
export function createArchiveScanner(directory,{maxTextBytes=64*1024*1024}={}){
  const cache=new Map();
  let textBytes=0,previousRoot=null;
  function forget(path){
    const old=cache.get(path);
    if(old){textBytes-=old.textBytes;cache.delete(path);}
  }
  return async function scan(query=''){
    const root=await realpath(directory),byDigest=new Map(),seen=new Set();
    if(root!==previousRoot){cache.clear();textBytes=0;previousRoot=root;}
    let invalidFiles=0;
    const needle=query.toLowerCase();
    for(const entry of await listObservations(root,query))byDigest.set(entry.digest,entry);
    for await(const path of walk(root,root,()=>invalidFiles++)){
      seen.add(path);
      try{
        const stat=await lstat(path,{bigint:true});
        if(!stat.isFile()||stat.isSymbolicLink())throw new Error('Invalid archive file');
        const key=fingerprint(stat);
        let entry=cache.get(path),match;
        if(!entry||entry.fingerprint!==key||needle&&entry.texts===null){
          const {snapshot}=await readArchive(root,path),digest=await semanticDigest(snapshot);
          if(fingerprint(await lstat(path,{bigint:true}))!==key)throw new Error('Archive changed during indexing');
          const texts=[snapshot.title,snapshot.source.conversationId,...Object.entries(snapshot.messages).flatMap(([id,m])=>[id,m.providerId,m.role,m.parentProviderId??'',...m.parts.flatMap(p=>[p.kind,p.text,p.language??'',p.availability])])].map(t=>t.toLowerCase());
          const bytes=texts.reduce((n,text)=>n+text.length*2,0);
          const summary={digest,path,source:snapshot.source,title:snapshot.title,createdAt:snapshot.createdAt,
            updatedAt:snapshot.updatedAt,exportedAt:snapshot.exportedAt,coverage:snapshot.coverage};
          forget(path);
          const retain=textBytes+bytes<=maxTextBytes;
          entry={fingerprint:key,summary,texts:retain?texts:null,textBytes:retain?bytes:0};
          cache.set(path,entry);textBytes+=entry.textBytes;
          match=!needle||texts.some(text=>text.includes(needle));
        }else match=!needle||entry.texts.some(text=>text.includes(needle));
        const {summary}=entry,old=byDigest.get(summary.digest);
        if(old&&(Date.parse(old.exportedAt)>Date.parse(summary.exportedAt)||
          old.exportedAt===summary.exportedAt&&old.path<=path))continue;
        byDigest.set(summary.digest,{...summary,match});
      }catch{forget(path);invalidFiles++;}
    }
    for(const path of cache.keys())if(!seen.has(path))forget(path);
    const groups=new Map(),sorted=[...byDigest.values()].sort((a,b)=>Date.parse(orderTime(b))-Date.parse(orderTime(a))||a.digest.localeCompare(b.digest));
    for(const entry of sorted){
      if(!entry.match)continue;
      const key=JSON.stringify([entry.source.provider,entry.source.conversationId]);
      if(!groups.has(key))groups.set(key,{source:entry.source,snapshots:[]});
      const {path,match,storage,...summary}=entry;
      groups.get(key).snapshots.push({...summary,sortTime:orderTime(entry),
        sortSource:entry.updatedAt?'updatedAt':entry.createdAt?'createdAt':'exportedAt'});
    }
    return {root,byDigest,groups:[...groups.values()],invalidFiles};
  };
}
export const scanArchive=(directory,query='')=>createArchiveScanner(directory)(query);
export async function loadArchive(index,digest){
  if(!/^[a-f0-9]{64}$/.test(digest))return null;
  const entry=index.byDigest.get(digest);
  if(!entry)return null;
  const archive=entry.storage==='sqlite'?await getObservation(index.root,digest):await readArchive(index.root,entry.path);
  if(!archive)return null;
  return await semanticDigest(archive.snapshot)===digest?archive:null;
}

export async function compactLegacyArchives(directory,backupDirectory){
  const root=await realpath(directory);
  await mkdir(backupDirectory,{recursive:true,mode:0o700});
  const backup=await realpath(backupDirectory);
  if(within(root,backup))throw Error('Backup must be outside the archive');
  const result={moved:0,retained:0,invalid:0};
  for await(const path of walk(root,root,()=>result.invalid++)){
    try{
      const before=fingerprint(await lstat(path,{bigint:true}));
      const {bytes,snapshot}=await readArchive(root,path);
      const {digest}=await writeObservation(root,snapshot,{originalBytes:bytes});
      const archived=await getObservation(root,digest);
      if(!archived?.bytes.equals(bytes)||fingerprint(await lstat(path,{bigint:true}))!==before){result.retained++;continue;}
      await rename(path,join(backup,digest+'-'+randomUUID()+'.json'));
      result.moved++;
    }catch{result.invalid++;}
  }
  return result;
}

export async function archiveUsage(directory){
  const root=await realpath(directory),seen=new Set(),categories={database:{bytes:0,allocatedBytes:0,files:0},legacyJSON:{bytes:0,allocatedBytes:0,files:0},attachments:{bytes:0,allocatedBytes:0,files:0},other:{bytes:0,allocatedBytes:0,files:0}};
  async function visit(path){
    for(const entry of await readdir(path,{withFileTypes:true})){
      const child=join(path,entry.name);
      if(entry.isSymbolicLink())continue;
      if(entry.isDirectory()){if(await realpath(child)===child)await visit(child);continue;}
      if(!entry.isFile())continue;
      let stat;try{stat=await lstat(child);}catch(e){if(e.code==='ENOENT')continue;throw e;}
      if(!stat.isFile())continue;
      const inode=stat.dev+':'+stat.ino;if(seen.has(inode))continue;seen.add(inode);
      const rel=relative(root,child),category=rel.startsWith('.assets/')?'attachments':rel.startsWith('.transcripts.sqlite3')?'database':rel.endsWith('.json')?'legacyJSON':'other';
      categories[category].bytes+=stat.size;categories[category].allocatedBytes+=stat.blocks*512;categories[category].files++;
    }
  }
  await visit(root);
  const db=await openStore(root);let observations=0,uniqueMessages=0;
  if(db){try{observations=db.prepare('SELECT count(*) AS n FROM observations').get().n;uniqueMessages=db.prepare('SELECT count(*) AS n FROM messages').get().n;}finally{db.close();}}
  return {categories,observations,uniqueMessages,totalBytes:Object.values(categories).reduce((n,c)=>n+c.bytes,0),allocatedBytes:Object.values(categories).reduce((n,c)=>n+c.allocatedBytes,0)};
}
