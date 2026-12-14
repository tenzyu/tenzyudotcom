import {open,mkdir,realpath,lstat,readdir,rename} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,relative,isAbsolute} from 'node:path';
import {randomUUID} from 'node:crypto';
import {parseSnapshot} from '../../transcript-core/src/index.mjs';

import {listObservations,getObservation,writeObservation,openStore,initializeArchive,databaseBudget} from './archive-db.mjs';
import {attachmentBudget} from './attachments.mjs';
export {writeObservation,initializeArchive};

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

export function createArchiveScanner(directory){
  return async function scan(query='',source=null){
    const root=await realpath(directory);
    const observations=await listObservations(root,query,source),byDigest=new Map(observations.map(entry=>[entry.digest,entry]));
    const groups=new Map(),sorted=observations.sort((a,b)=>Date.parse(orderTime(b))-Date.parse(orderTime(a))||a.digest.localeCompare(b.digest));
    for(const entry of sorted){
      if(!entry.match)continue;
      const key=JSON.stringify([entry.source.provider,entry.source.conversationId]);
      if(!groups.has(key))groups.set(key,{source:entry.source,snapshots:[]});
      const {match,...summary}=entry;
      groups.get(key).snapshots.push({...summary,sortTime:orderTime(entry),sortSource:entry.updatedAt?'updatedAt':entry.createdAt?'createdAt':'exportedAt'});
    }
    return {root,byDigest,groups:[...groups.values()],invalidFiles:0};
  };
}
export const scanArchive=(directory,query='')=>createArchiveScanner(directory)(query);
export async function loadArchive(index,digest){
  if(!/^[a-f0-9]{64}$/.test(digest))return null;
  return getObservation(index.root,digest);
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
  const db=await openStore(root);let observations=0,uniqueMessages=0,renderedObservations=0,renderedObservationBytes=0;
  if(db){try{observations=db.prepare('SELECT count(*) AS n FROM observations').get().n;uniqueMessages=db.prepare('SELECT count(*) AS n FROM messages').get().n;const rendered=db.prepare('SELECT count(*) AS n,coalesce(sum(size),0) AS bytes FROM rendered_observations').get();renderedObservations=rendered.n;renderedObservationBytes=rendered.bytes;}finally{db.close();}}
  return {categories,observations,uniqueMessages,renderedObservations,renderedObservationBytes,databaseBudgetBytes:databaseBudget(),attachmentBudgetBytes:attachmentBudget(),retention:'retain-all; reject new writes when budget is exhausted',totalBytes:Object.values(categories).reduce((n,c)=>n+c.bytes,0),allocatedBytes:Object.values(categories).reduce((n,c)=>n+c.allocatedBytes,0)};
}
