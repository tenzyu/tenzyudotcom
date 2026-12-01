import {createHash,randomUUID} from 'node:crypto';
import {open,realpath,lstat,mkdir,unlink} from 'node:fs/promises';
import {constants,openSync,closeSync,fstatSync,readSync,fsyncSync,linkSync,readdirSync,lstatSync} from 'node:fs';
import {openStore} from './archive-db.mjs';
import {join} from 'node:path';

const maxBytes=64*1024*1024;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
export function attachmentReference(snapshot,messageId,partIndex){
  const part=snapshot.messages[messageId]?.parts[partIndex];
  if(part?.kind!=='file'||part.availability!=='reference-only')return null;
  let value;try{value=JSON.parse(part.text);}catch{return null;}
  if(!value||typeof value.id!=='string'||!/^file[-_][A-Za-z0-9_-]{1,128}$/.test(value.id))return null;
  if(typeof value.name!=='string'||!value.name)return null;
  if(value.size!==null&&(!Number.isSafeInteger(value.size)||value.size<0))return null;
  return {key:hash(JSON.stringify([snapshot.source.provider,snapshot.source.conversationId,value.id,value.name,value.size])),
    id:value.id,name:value.name,size:value.size,mime:typeof value.mime==='string'?value.mime:null};
}
async function dir(root,name,create){
  const path=join(root,name);
  if(create)await mkdir(path,{recursive:false,mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
  if(await realpath(path)!==path||!(await lstat(path)).isDirectory())throw new Error('Unsafe attachment directory');
  return path;
}
async function read(path,max=maxBytes){
  const file=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try{
    const stat=await file.stat();
    if(!stat.isFile()||stat.size>max)throw new Error('Invalid or oversized attachment');
    const bytes=Buffer.alloc(stat.size+1);
    let offset=0;
    while(offset<bytes.length){
      const {bytesRead}=await file.read(bytes,offset,bytes.length-offset,offset);
      if(!bytesRead)break;
      offset+=bytesRead;
    }
    const after=await file.stat();
    if(offset!==stat.size||after.size!==stat.size||after.mtimeMs!==stat.mtimeMs)throw new Error('Attachment changed during read');
    return bytes.subarray(0,offset);
  }finally{await file.close();}
}
export function attachmentBudget(){
  const value=Number(process.env.TRANSCRIPT_ATTACHMENT_MAX_BYTES??8*1024**3);
  if(!Number.isSafeInteger(value)||value<4096)throw Error('Invalid attachment budget');
  return value;
}
const charged=stat=>Math.max(4096,stat.size,stat.blocks*512);
function existing(path,max=maxBytes){
  let fd;
  try{fd=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));}
  catch(e){if(e.code==='ENOENT')return null;throw e;}
  try{
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.size>max)throw Error('Invalid attachment file');
    const bytes=Buffer.alloc(stat.size+1);let offset=0;
    while(offset<bytes.length){const n=readSync(fd,bytes,offset,bytes.length-offset,offset);if(!n)break;offset+=n;}
    const after=fstatSync(fd);
    if(offset!==stat.size||after.size!==stat.size||after.mtimeMs!==stat.mtimeMs)throw Error('Attachment changed during read');
    return bytes.subarray(0,offset);
  }finally{closeSync(fd);}
}
function syncDirectory(path){const fd=openSync(path,'r');try{fsyncSync(fd);}finally{closeSync(fd);}}
function used(directory,pattern){
  let total=0;
  for(const name of readdirSync(directory)){
    if(!pattern.test(name))continue;
    const stat=lstatSync(join(directory,name));
    if(!stat.isFile())throw Error('Unsafe attachment storage');
    total+=charged(stat);
  }
  return total;
}
async function stage(path,bytes){
  const temp=path+'.'+randomUUID()+'.tmp',file=await open(temp,'wx',0o600);
  try{await file.writeFile(bytes);await file.sync();return temp;}
  catch(e){await unlink(temp).catch(()=>{});throw e;}
  finally{await file.close();}
}
// Association is explicit. Filename similarity alone is not proof of identity.
export async function attachFile(directory,reference,path){
  return attachBytes(directory,reference,await read(path));
}
export async function attachBytes(directory,reference,bytes){
  if(!reference||!/^[a-f0-9]{64}$/.test(reference.key))throw new Error('Invalid attachment reference');
  if(!Buffer.isBuffer(bytes)||bytes.length>maxBytes)throw new Error('Invalid or oversized attachment');
  if(reference.size!==null&&bytes.length!==reference.size)throw new Error('Attachment size differs from observed metadata');
  const root=await realpath(directory),assets=await dir(root,'.assets',true),objects=await dir(assets,'objects',true),refs=await dir(assets,'refs',true);
  const digest=hash(bytes);
  const objectPath=join(objects,digest+'.bin'),refPath=join(refs,reference.key+'.ref');
  let objectTemp,refTemp,db;
  try{
    objectTemp=await stage(objectPath,bytes);
    refTemp=await stage(refPath,Buffer.from(digest));
    // SQLite's writer lock serializes the CAS commit across receiver and viewer processes.
    // Only the bounded metadata checks and filesystem publication run under the lock.
    db=await openStore(root,{create:true});
    db.exec('BEGIN IMMEDIATE');
    try{
      const association=existing(refPath,64);
      if(association&&association.toString()!==digest)throw Error('Attachment association conflict');
      const object=existing(objectPath);
      if(object&&!object.equals(bytes))throw Error('Attachment integrity mismatch');
      if(association&&!object)throw Error('Attachment object missing');
      const additional=(object?0:charged(lstatSync(objectTemp)))+(association?0:charged(lstatSync(refTemp)));
      if(additional&&used(objects,/^[a-f0-9]{64}\.bin$/)+used(refs,/^[a-f0-9]{64}\.ref$/)+additional>attachmentBudget())
        throw Error('Attachment storage budget exceeded');
      if(!object){linkSync(objectTemp,objectPath);syncDirectory(objects);}
      if(!association){linkSync(refTemp,refPath);syncDirectory(refs);db.prepare("UPDATE settings SET value=CAST(value AS INTEGER)+1 WHERE key='archive-generation'").run();}
      db.exec('COMMIT');return {digest,size:bytes.length};
    }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}
  }finally{
    db?.close();
    if(objectTemp)await unlink(objectTemp).catch(()=>{});
    if(refTemp)await unlink(refTemp).catch(()=>{});
  }
}
export async function loadAttachment(directory,reference){
  if(!reference||!/^[a-f0-9]{64}$/.test(reference.key))return null;
  try{
    const root=await realpath(directory),assets=await dir(root,'.assets',false),refs=await dir(assets,'refs',false),objects=await dir(assets,'objects',false);
    const digest=(await read(join(refs,reference.key+'.ref'),64)).toString();
    if(!/^[a-f0-9]{64}$/.test(digest))throw new Error('Invalid attachment association');
    const bytes=await read(join(objects,digest+'.bin'));
    if(hash(bytes)!==digest||reference.size!==null&&bytes.length!==reference.size)throw new Error('Attachment integrity mismatch');
    return bytes;
  }catch(error){if(error.code==='ENOENT')return null;throw error;}
}

export async function attachmentInfo(directory,reference){
  if(!reference||!/^[a-f0-9]{64}$/.test(reference.key))return {archived:false};
  try{
    const root=await realpath(directory),assets=await dir(root,'.assets',false),refs=await dir(assets,'refs',false),objects=await dir(assets,'objects',false);
    const digest=(await read(join(refs,reference.key+'.ref'),64)).toString();
    if(!/^[a-f0-9]{64}$/.test(digest))throw Error('Invalid attachment association');
    const stat=await lstat(join(objects,digest+'.bin'));
    if(!stat.isFile()||stat.size>maxBytes||reference.size!==null&&stat.size!==reference.size)throw Error('Invalid attachment object');
    return {archived:true,size:stat.size};
  }catch(e){if(e.code==='ENOENT')return {archived:false};throw e;}
}
