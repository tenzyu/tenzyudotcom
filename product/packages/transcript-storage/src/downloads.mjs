import {readdir,realpath,lstat,unlink} from 'node:fs/promises';
import {join,basename,extname,relative,isAbsolute} from 'node:path';
import {homedir} from 'node:os';
import {attachFile,loadAttachment} from './attachments.mjs';

const cap=64*1024*1024;
const fingerprint=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
const within=(root,path)=>{const rel=relative(root,path);return rel!== '..'&&!rel.startsWith('../')&&!isAbsolute(rel);};
function matches(expected,name){
  if(!expected||basename(expected)!==expected||basename(name)!==name||/[\\\x00-\x1f]/.test(expected+name))return false;
  if(name===expected)return true;
  const ext=extname(expected),stem=expected.slice(0,expected.length-ext.length),prefix=stem+' (';
  return name.startsWith(prefix)&&name.endsWith(')'+ext)&&/^\d+$/.test(name.slice(prefix.length,name.length-ext.length-1));
}
async function downloadRoot(directory){
  try{
    const root=await realpath(process.env.TRANSCRIPT_DOWNLOADS_DIR??join(homedir(),'Downloads')),archive=await realpath(directory);
    if(within(archive,root))throw Error('Downloads directory must be outside the archive');
    if(!(await lstat(root)).isDirectory())throw Error('Invalid downloads directory');
    return root;
  }catch(e){if(e.code==='ENOENT')return null;throw e;}
}
async function candidate(root,reference,name){
  if(typeof name!=='string'||!matches(reference.name,name))return null;
  const path=join(root,name),s=await lstat(path,{bigint:true});
  if(!s.isFile()||s.isSymbolicLink()||s.size>BigInt(cap)||reference.size!==null&&s.size!==BigInt(reference.size)||await realpath(path)!==path)return null;
  return {name,size:Number(s.size),modifiedAt:new Date(Number(s.mtimeMs)).toISOString(),fingerprint:fingerprint(s)};
}
export async function findDownloadCandidates(directory,reference){
  const root=await downloadRoot(directory);if(!root)return [];
  const found=[];
  for(const entry of await readdir(root,{withFileTypes:true})){
    if(!entry.isFile()||!matches(reference.name,entry.name))continue;
    try{const row=await candidate(root,reference,entry.name);if(row)found.push(row);}catch(e){if(e.code!=='ENOENT')throw e;}
  }
  return found.sort((a,b)=>b.modifiedAt.localeCompare(a.modifiedAt)||a.name.localeCompare(b.name)).slice(0,20);
}
export async function adoptDownload(directory,reference,selected){
  const root=await downloadRoot(directory);if(!root)throw Error('Downloads directory unavailable');
  const before=await candidate(root,reference,selected?.name);
  if(!before||before.fingerprint!==selected.fingerprint)throw Error('Download changed');
  const path=join(root,before.name),result=await attachFile(directory,reference,path);
  if(!await loadAttachment(directory,reference))throw Error('Archive verification failed');
  try{
    const after=await candidate(root,reference,before.name);
    if(!after||after.fingerprint!==before.fingerprint)return {...result,moved:false};
    await unlink(path);
    return {...result,moved:true};
  }catch{return {...result,moved:false};}
}
