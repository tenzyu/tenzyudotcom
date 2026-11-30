import {mkdir,open,readFile,lstat} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {startReceiver} from '../native/receiver.mjs';

const config=join(process.env.XDG_CONFIG_HOME??join(homedir(),'.config'),'transcript-exporter');
const path=join(config,'receiver-token');
const arg=process.argv[2];
if(arg==='--init-token'){
  await mkdir(config,{recursive:true,mode:0o700});
  try{
    const file=await open(path,'wx',0o600);
    try{await file.writeFile(randomBytes(32).toString('hex')+'\n');await file.sync();}finally{await file.close();}
  }catch(error){if(error.code!=='EEXIST')throw error;}
}
if(!arg)throw new Error('Usage: node scripts/receiver.mjs --init-token | DIRECTORY');
const stat=await lstat(path);
if(!stat.isFile()||(stat.mode&0o077)!==0)throw new Error('Receiver token must be a private regular file (0600)');
const token=(await readFile(path,'utf8')).trim();
if(!/^[a-f0-9]{64}$/.test(token))throw new Error('Invalid receiver token');
if(arg==='--init-token')console.log(token);
else{
  await startReceiver({directory:resolve(arg),token});
  console.log('Transcript receiver listening on 127.0.0.1:17383');
}
