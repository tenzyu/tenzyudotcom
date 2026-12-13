import {mkdir,writeFile,realpath,rename,rm,readFile,lstat} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {receiverUnits} from './receiver-units.mjs';

if(process.platform!=='linux'||!process.argv[2])throw new Error('Usage: node scripts/install-receiver-service.mjs ARCHIVE_DIRECTORY (Linux systemd user session)');
const directory=resolve(process.argv[2]);
const receiver=fileURLToPath(new URL('./receiver.mjs',import.meta.url));
const config=process.env.XDG_CONFIG_HOME??join(homedir(),'.config');
const tokenPath=join(config,'transcript-exporter','receiver-token');
await realpath(tokenPath);
const unitDir=join(config,'systemd','user');
await mkdir(unitDir,{recursive:true,mode:0o700});
const servicePath=join(unitDir,'transcript-receiver.service');
const socketPath=join(unitDir,'transcript-receiver.socket');
const service='transcript-receiver.service',socket='transcript-receiver.socket';
const units=receiverUnits({node:process.execPath,receiver,directory});
const run=(...args)=>{
  const result=spawnSync('systemctl',['--user',...args],{stdio:'inherit'});
  if(result.error||result.status!==0)throw result.error??new Error('systemctl failed: '+args.join(' '));
};
const state=(verb,name)=>{
  const result=spawnSync('systemctl',['--user','show',name,'--property=LoadState,ActiveState,UnitFileState'],{encoding:'utf8'});
  if(result.error)throw result.error;
  const values=Object.fromEntries((result.stdout??'').trim().split('\n').filter(line=>line.includes('=')).map(line=>line.split('=',2)));
  if(values.LoadState==='not-found')return verb==='is-active'?'inactive':'not-found';
  if(result.status!==0||values.LoadState!=='loaded')throw new Error('Cannot safely determine unit state for '+name);
  const value=values[verb==='is-active'?'ActiveState':'UnitFileState'];
  const allowed=verb==='is-active'?['active','inactive','failed']:['enabled','disabled','static'];
  if(!allowed.includes(value))throw new Error('Unsupported '+name+' '+verb+': '+(value||'no result'));
  return value;
};
// Check manager connectivity before touching local unit files.
run('show','--property=Version','--value');
const previous=await Promise.all([servicePath,socketPath].map(async path=>{
  try{
    const stat=await lstat(path);
    if(!stat.isFile())throw new Error('Refusing to replace a non-regular unit file: '+path);
    return await readFile(path);
  }catch(e){if(e.code==='ENOENT')return null;throw e;}
}));
const enabledStates=[service,socket].map(name=>state('is-enabled',name));
const wasEnabled=enabledStates.map(value=>value==='enabled');
const wasActive=[service,socket].map(name=>state('is-active',name)==='active');
if(previous.some((value,i)=>value===null&&(enabledStates[i]!=='not-found'||wasActive[i])))
  throw new Error('Refusing to replace a unit owned outside the installer');
// Write to private staging files first, then rename, preserving original files
// in memory for rollback. Never touch the archive or pairing token.
async function replace(path,content){
  const staged=path+'.new-'+process.pid;
  try{await writeFile(staged,content,{mode:0o600,flag:'wx'});await rename(staged,path);}
  finally{await rm(staged,{force:true});}
}
try{
  // Remove the old eager default.target dependency before enabling the socket.
  if(wasActive[1])run('stop',socket);
  if(wasActive[0])run('stop',service);
  if(wasEnabled[0])run('disable',service);
  await replace(servicePath,units.service);
  await replace(socketPath,units.socket);
  run('daemon-reload');
  run('enable','--now',socket);
}catch(error){
  try{
    if(state('is-active',socket)==='active')run('stop',socket);
    if(state('is-active',service)==='active')run('stop',service);
    if(state('is-enabled',socket)==='enabled')run('disable',socket);
    for(const [i,path] of [servicePath,socketPath].entries()){
      if(previous[i]===null)await rm(path,{force:true});else await replace(path,previous[i]);
    }
    run('daemon-reload');
    for(const [i,name] of [service,socket].entries())if(wasEnabled[i])run('enable',name);
    for(const [i,name] of [socket,service].entries())if(wasActive[1-i])run('start',name);
  }catch(rollback){throw new AggregateError([error,rollback],'Receiver installation and rollback failed');}
  throw error;
}
