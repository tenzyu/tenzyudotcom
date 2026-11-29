import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {visibleSnapshot} from '../src/capture.mjs';
import {scanArchive} from '../../../packages/transcript-storage/src/index.mjs';
const snapshot=visibleSnapshot({id:'s',conversationId:'c',title:'Fixture',exportedAt:'2026-01-01T00:00:00Z',rows:[{id:'m',role:'user',parts:[{kind:'markdown',text:'日本語',language:null,availability:'inline'}]}]});
function call(directory,s=snapshot){
  const body=Buffer.from(JSON.stringify({type:'writeSnapshot',directory,snapshot:s})),header=Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  const child=spawnSync(process.execPath,[new URL('../native/host.mjs',import.meta.url).pathname],{input:Buffer.concat([header,body]),timeout:5000});
  assert.equal(child.status,0,child.stderr?.toString());assert.equal(child.stdout.readUInt32LE(0),child.stdout.length-4);
  return JSON.parse(child.stdout.subarray(4));
}
test('native framing to real atomic archive and viewer index',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'transcript-native-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const first=call(dir);assert.equal(first.ok,true);assert.equal(first.created,true);
  assert.deepEqual(JSON.parse(await readFile(first.path,'utf8')),snapshot);
  const second=call(dir,{...snapshot,id:'second'});assert.equal(second.created,false);assert.equal(second.path,first.path);
  assert.equal((await scanArchive(dir)).groups.length,1);
  assert.equal(call('relative').ok,false);assert.equal(call(dir,{...snapshot,schemaVersion:999}).ok,false);
});
