#!/usr/bin/env node
import {isAbsolute} from 'node:path';
import {writeObservation} from '../../../packages/transcript-storage/src/index.mjs';
const max=64*1024*1024;
export async function handle(message){
  if(message?.type!=='writeSnapshot'||typeof message.directory!=='string'||!isAbsolute(message.directory))
    throw new Error('Expected writeSnapshot with an absolute archive directory');
  return {ok:true,...await writeObservation(message.directory,message.snapshot)};
}
async function read(){
  const chunks=[];let size=0,length;
  for await(const chunk of process.stdin){
    chunks.push(chunk);size+=chunk.length;
    if(size>max+4)throw new Error('Frame exceeds limit');
    if(length===undefined&&size>=4){length=Buffer.concat(chunks,size).readUInt32LE(0);if(length>max)throw new Error('Frame exceeds limit');}
    if(length!==undefined&&size>=length+4){
      if(size!==length+4)throw new Error('Unexpected trailing bytes');
      return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size).subarray(4)));
    }
  }
  throw new Error('Truncated frame');
}
function send(value){
  const body=Buffer.from(JSON.stringify(value)),header=Buffer.alloc(4);
  header.writeUInt32LE(body.length);process.stdout.write(Buffer.concat([header,body]));
}
try{send(await handle(await read()));}catch(error){send({ok:false,error:String(error.message??error)});}
