import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startReceiver} from '../native/receiver.mjs';
import {visibleSnapshot} from '../src/capture.mjs';
import {scanArchive} from '../../../packages/transcript-storage/src/index.mjs';
const snapshot=visibleSnapshot({id:'s',conversationId:'c',title:'Fixture',exportedAt:'2026-01-01T00:00:00Z',
  rows:[{id:'m',role:'user',parts:[{kind:'markdown',text:'first',language:null,availability:'inline'}]}]});
test('loopback receiver authorizes, durably stores versions, and deduplicates concurrent deliveries',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'transcript-receiver-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const token='a'.repeat(64),server=await startReceiver({directory:dir,token,port:0});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  assert.equal(server.address().address,'127.0.0.1');
  const url='http://127.0.0.1:'+server.address().port+'/v1/snapshots';
  const send=(s,t=token)=>fetch(url,{method:'POST',headers:{Authorization:'Bearer '+t,'Content-Type':'application/json'},body:JSON.stringify(s)});
  assert.equal((await send(snapshot,'b'.repeat(64))).status,403);
  assert.equal((await send({...snapshot,schemaVersion:2})).status,400);
  const [a,b]=await Promise.all([send(snapshot),send({...snapshot,id:'different'})]).then(rs=>Promise.all(rs.map(r=>r.json())));
  assert.equal(a.digest,b.digest);assert.equal([a,b].filter(r=>r.created).length,1);
  const second=structuredClone(snapshot);second.messages.m0.parts[0].text='updated';
  assert.equal((await (await send(second)).json()).created,true);
  assert.equal((await readdir(dir)).filter(name=>name.endsWith('.json')).length,0);
  assert.equal((await scanArchive(dir)).groups[0].snapshots.length,2);
  const index=await scanArchive(dir,'updated');assert.equal(index.groups.length,1);assert.equal(index.groups[0].snapshots.length,1);
});
