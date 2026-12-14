import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {putLiveFrame,liveState,LIVE_TTL} from '../src/live.mjs';
import {openStore,initializeArchive} from '../src/archive-db.mjs';
import {listRenderedObservations,listRenderedOnlyConversations,RENDERED_OBSERVATION_LIMIT} from '../src/rendered-observations.mjs';
const id='00000000-0000-4000-8000-000000000009';
const frame=(sequence,text,session='00000000-0000-4000-8000-000000000001')=>({session,sequence,conversationId:id,title:'Fixture',generating:false,source:'waiting',rows:[],renderedTail:{text,truncated:false}});
test('identity-free text is persisted independently of live lease, deduplicated and not replaced by transient states',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rendered-observations-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const now=Date.now();
  assert.equal((await putLiveFrame(dir,frame(1,'prompt\n思考中'),now)).renderedObservation.changed,true);
  assert.equal((await putLiveFrame(dir,frame(2,'prompt\ncompleted answer'),now+1)).renderedObservation.changed,true);
  assert.equal((await putLiveFrame(dir,frame(3,'prompt\ncompleted answer'),now+2)).renderedObservation.changed,false);
  assert.equal((await putLiveFrame(dir,frame(2,'stale replay'),now+3)).accepted,false);
  assert.equal((await putLiveFrame(dir,frame(1,'prompt\ncompleted answer','00000000-0000-4000-8000-000000000002'),now+4)).renderedObservation.changed,false);
  assert.equal((await liveState(dir,now+LIVE_TTL+100)).frames.length,0);
  const rows=await listRenderedObservations(dir,id);
  assert.deepEqual(rows.map(r=>r.text),['prompt\n思考中','prompt\ncompleted answer']);
  assert.ok(rows.every(r=>r.identity==='unverified'&&r.method==='rendered-dom'&&r.key.length===64));
  assert.deepEqual((await listRenderedOnlyConversations(dir)).map(r=>r.conversationId),[id]);
  const db=await openStore(dir,{create:true});
  try{
    // Fill logical record budget without creating thousands of large fixtures.
    const insert=db.prepare('INSERT INTO rendered_observations(key,conversation_id,title,observed_at,session,sequence,truncated,body,size) VALUES (?,?,?,?,?,?,?,?,?)');
    for(let i=2;i<RENDERED_OBSERVATION_LIMIT;i++)insert.run('test-'+i,'other','Fixture','2026-01-01T00:00:00Z','session',i,0,Buffer.from('fixture'),1);
  }finally{db.close();}
  assert.deepEqual((await putLiveFrame(dir,frame(4,'new observation'),now+5)).renderedObservation,{saved:false,reason:'rendered-observation-budget'});
  assert.deepEqual((await listRenderedObservations(dir,id)).map(r=>r.text),rows.map(r=>r.text));
  const live=(await liveState(dir,now+6)).frames[0];
  assert.equal(live.renderedAdmission.status,'rejected');
  assert.equal(live.renderedAdmission.reason,'rendered-observation-budget');
});
test('v6 database upgrade keeps legacy records and creates an independent observation store',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rendered-migration-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  await initializeArchive(dir);
  const db=await openStore(dir,{create:true});
  try{
    db.prepare('INSERT INTO rendered_evidence VALUES (?,?,?,?,?,?,?,?)').run('legacy',id,'anchor','prompt','old evidence','2026-01-01T00:00:00Z',100,'digest');
    db.exec('DROP TABLE rendered_observations; PRAGMA user_version=6;');
  }finally{db.close();}
  await initializeArchive(dir);
  const upgraded=await openStore(dir);
  try{assert.equal(upgraded.prepare('PRAGMA user_version').get().user_version,8);assert.equal(upgraded.prepare('SELECT text FROM rendered_evidence').get().text,'old evidence');}
  finally{upgraded.close();}
  assert.equal((await putLiveFrame(dir,frame(1,'new observation'))).renderedObservation.saved,true);
});

test('v7 text records keep their identity, structured records preserve the tree after restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rendered-format-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const {renderedSurfaceText}=await import('../../transcript-core/src/rendered-surface.mjs');
  const now=Date.now();
  const presentation={version:1,node:['div',{},[['h2',{},['Results']],['table',{},[['tbody',{},[['tr',{},[['td',{},['Accepted']],['td',{},['16']]]]]]]]]]};
  const text=renderedSurfaceText(presentation),legacy=await putLiveFrame(dir,frame(1,text),now);
  const old=await openStore(dir,{create:true});
  try{old.exec('ALTER TABLE rendered_observations DROP COLUMN format; PRAGMA user_version=7;');}finally{old.close();}
  await initializeArchive(dir);
  const f=frame(2,text);f.renderedTail.presentation=presentation;
  const rich=await putLiveFrame(dir,f,now+1);
  assert.equal(rich.renderedObservation.format,'presentation-v1');
  assert.notEqual(rich.renderedObservation.key,legacy.renderedObservation.key);
  assert.equal((await putLiveFrame(dir,{...f,sequence:3},now+2)).renderedObservation.changed,false);
  const rows=await listRenderedObservations(dir,id);
  assert.deepEqual(rows.map(r=>r.key),[legacy.renderedObservation.key,rich.renderedObservation.key]);
  assert.equal(rows[0].presentation,undefined);
  assert.deepEqual(rows[1].presentation,presentation);
  assert.equal(rows[1].text,text);
  await assert.rejects(putLiveFrame(dir,{...f,sequence:4,renderedTail:{...f.renderedTail,text:'mismatch'}},now+3),/differs/);
});
