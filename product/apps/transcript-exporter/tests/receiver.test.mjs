import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startReceiver} from '../native/receiver.mjs';
import {scanArchive} from '../../../packages/transcript-storage/src/index.mjs';
const snapshot={schemaVersion:1,id:'s',source:{provider:'chatgpt',conversationId:'c'},title:'Fixture',createdAt:null,updatedAt:null,exportedAt:'2026-01-01T00:00:00Z',capture:{method:'observed-network',freshness:'unverified',rawRecordCount:1},coverage:{activePath:'observed-complete',revisions:'not-loaded',assets:'unavailable'},messages:{m0:{providerId:'m',role:'user',createdAt:null,parentProviderId:null,hasVersions:false,parts:[{kind:'markdown',text:'first',language:null,availability:'inline'}]}},activePath:['m0'],revisions:[]};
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

test('authorized small attachment prefetch is bound to a persisted observation',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'transcript-prefetch-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const token='a'.repeat(64),server=await startReceiver({directory:dir,token,port:0});t.after(()=>new Promise(r=>server.close(r)));
  const base='http://127.0.0.1:'+server.address().port,auth={Authorization:'Bearer '+token};
  const s=structuredClone(snapshot);s.messages.m0.parts.push({kind:'file',text:JSON.stringify({id:'file-test',name:'tiny.txt',mime:'text/plain',size:3}),language:null,availability:'reference-only'});
  const receipt=await (await fetch(base+'/v1/snapshots',{method:'POST',headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify(s)})).json();
  const url=base+'/v1/attachments?id='+receipt.digest+'&message=m0&part=1';
  assert.equal((await fetch(url)).status,403);
  assert.equal((await (await fetch(url,{headers:auth})).json()).archived,false);
  assert.equal((await fetch(url,{method:'POST',headers:{...auth,'Content-Type':'application/octet-stream'},body:Buffer.from('xx')})).status,400);
  assert.equal((await (await fetch(url,{method:'POST',headers:{...auth,'Content-Type':'application/octet-stream'},body:Buffer.from('abc')})).json()).archived,true);
  assert.equal((await (await fetch(url,{headers:auth})).json()).archived,true);
  assert.equal((await fetch(url.replace('part=1','part=2'),{headers:auth})).status,404);
});

test('live frames require authentication and never create archive observations',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'transcript-live-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const token='a'.repeat(64),server=await startReceiver({directory:dir,token,port:0});t.after(()=>new Promise(r=>server.close(r)));
  const url='http://127.0.0.1:'+server.address().port+'/v1/live';
  const frame={session:'00000000-0000-4000-8000-000000000001',sequence:1,conversationId:'00000000-0000-4000-8000-000000000009',title:'Live',generating:true,rows:[{id:'00000000-0000-4000-8000-000000000002',role:'assistant',text:'streaming'}]};
  const send=(f,secret=token)=>fetch(url,{method:'POST',headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},body:JSON.stringify(f)});
  assert.equal((await send(frame,'b'.repeat(64))).status,403);
  assert.equal((await send(frame)).status,200);
  const {liveState,LIVE_TTL}=await import('../../../packages/transcript-storage/src/live.mjs');
  assert.equal((await liveState(dir)).frames[0].rows[0].text,'streaming');
  assert.equal((await scanArchive(dir)).groups.length,0);
  assert.equal((await send({...frame,sequence:2,rows:[{...frame.rows[0],text:'updated'}]})).status,200);
  await send(frame);assert.equal((await liveState(dir)).frames[0].rows[0].text,'updated');
  assert.equal((await liveState(dir,Date.now()+LIVE_TTL+100)).frames.length,0);
});

test('presentation is authorized, revision bound, deduplicated and inert',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'transcript-presentation-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const token='a'.repeat(64),server=await startReceiver({directory:dir,token,port:0});t.after(()=>new Promise(r=>server.close(r)));
  const base='http://127.0.0.1:'+server.address().port,auth={Authorization:'Bearer '+token},headers={...auth,'Content-Type':'application/json'};
  const s=structuredClone(snapshot);s.messages.m0.role='assistant';s.messages.m0.parts[0].text='<card><text>README.md</text><text>RESUME.md</text><text>design-contract.md</text></card>';
  const write=async s=>(await (await fetch(base+'/v1/snapshots',{method:'POST',headers,body:JSON.stringify(s)})).json()).digest;
  const digest=await write(s),endpoint=d=>base+'/v1/presentation?id='+d+'&message=m0&part=0&block=0',url=endpoint(digest);
  const post=(url,value)=>fetch(url,{method:'POST',headers,body:JSON.stringify(value)});
  const artifact={version:1,node:['div',{},[['strong',{},['README.md']],['div',{},['RESUME.md']],['div',{},['design-contract.md']]]]};
  assert.equal((await fetch(url)).status,403);
  assert.equal((await post(url,{version:1,node:['script',{},['README.md']]})).status,409);
  assert.equal((await post(url,artifact)).status,200);
  assert.equal((await post(url,artifact)).status,200);
  assert.equal((await readdir(join(dir,'.assets','objects'))).length,1);
  const newer=structuredClone(s);newer.messages.m0.parts[0].text+=' changed';
  const newDigest=await write(newer);
  assert.equal((await (await fetch(endpoint(newDigest),{headers:auth})).json()).archived,false);
  const {presentationContext,loadPresentation}=await import('../../../packages/transcript-storage/src/presentation-store.mjs');
  const refs=await presentationContext(dir,digest,'m0',0);
  assert.deepEqual(await loadPresentation(dir,refs[0].reference),artifact);
});

test('receiver acknowledges identity-free durable rendered content without creating provider messages',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'transcript-rendered-receiver-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const token='a'.repeat(64),server=await startReceiver({directory:dir,token,port:0});t.after(()=>new Promise(r=>server.close(r)));
  const url='http://127.0.0.1:'+server.address().port+'/v1/live';
  const frame={session:'00000000-0000-4000-8000-000000000001',conversationId:'00000000-0000-4000-8000-000000000009',sequence:1,title:'Rendered',source:'waiting',generating:false,rows:[],renderedTail:{text:'Prompt\nFull response',truncated:false}};
  const send=secret=>fetch(url,{method:'POST',headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},body:JSON.stringify(frame)});
  assert.equal((await send('b'.repeat(64))).status,403);
  const receipt=await (await send(token)).json();
  assert.equal(receipt.renderedObservation.saved,true);
  const {listRenderedObservations}=await import('../../../packages/transcript-storage/src/rendered-observations.mjs');
  assert.equal((await listRenderedObservations(dir,frame.conversationId))[0].text,frame.renderedTail.text);
  assert.equal((await scanArchive(dir)).groups.length,0);
});
