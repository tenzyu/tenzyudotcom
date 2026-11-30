import {createHash,randomUUID} from 'node:crypto';
import {open,realpath,lstat,mkdir,link,unlink} from 'node:fs/promises';
import {constants} from 'node:fs';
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
async function install(path,bytes){
  const temp=path+'.'+randomUUID()+'.tmp',file=await open(temp,'wx',0o600);
  try{
    try{await file.writeFile(bytes);await file.sync();}finally{await file.close();}
    try{await link(temp,path);}
    catch(error){
      if(error.code!=='EEXIST')throw error;
      if(!(await read(path)).equals(bytes))throw new Error('Attachment association conflict');
    }
    const parent=await open(join(path,'..'),'r');
    try{await parent.sync();}finally{await parent.close();}
  }finally{await unlink(temp).catch(()=>{});}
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
  await install(join(objects,digest+'.bin'),bytes);
  await install(join(refs,reference.key+'.ref'),Buffer.from(digest));
  return {digest,size:bytes.length};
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
