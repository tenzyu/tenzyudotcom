import {spawn} from 'node:child_process';
import {once} from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readdir,readFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {writeObservation,getObservation,openStore,getOrganization,setOrganization} from '../src/archive-db.mjs';
import {scanArchive,loadArchive,compactLegacyArchives,archiveUsage} from '../src/index.mjs';
function snapshot(text='first',id='s'){
  return {schemaVersion:1,id,source:{provider:'chatgpt',conversationId:'c'},title:'Fixture',createdAt:null,updatedAt:null,exportedAt:'2026-01-01T00:00:00Z',capture:{method:'visible-dom',freshness:'unverified',rawRecordCount:2},coverage:{activePath:'partial',revisions:'not-loaded',assets:'unavailable'},messages:{m0:{providerId:'1',role:'user',createdAt:null,parentProviderId:null,hasVersions:false,parts:[{kind:'markdown',text:'unchanged 日本語',language:null,availability:'inline'}]},m1:{providerId:'2',role:'assistant',createdAt:null,parentProviderId:'1',hasVersions:false,parts:[{kind:'markdown',text,language:null,availability:'inline'}]}},activePath:['m0','m1'],revisions:[]};
}
test('compressed messages are shared, original bytes and legacy JSON remain readable, labels survive reopen',async t=>{
  const root=await mkdtemp(join(tmpdir(),'archive-db-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const first=snapshot(),second=snapshot('second','next'),raw=Buffer.from(JSON.stringify(first,null,2)+'\n');
  const [a,b]=await Promise.all([writeObservation(root,first,{originalBytes:raw}),writeObservation(root,first,{originalBytes:raw})]);
  assert.equal([a,b].filter(r=>r.created).length,1);
  const next=await writeObservation(root,second);
  assert.deepEqual((await getObservation(root,a.digest)).bytes,raw);
  assert.deepEqual((await getObservation(root,next.digest)).snapshot,second);
  const db=await openStore(root);try{assert.equal(db.prepare('SELECT count(*) AS n FROM messages').get().n,3);}finally{db.close();}
  const legacy=snapshot('legacy');legacy.source.conversationId='legacy';
  await writeFile(join(root,'legacy.json'),JSON.stringify(legacy));
  assert.equal((await scanArchive(root)).groups.length,1);
  await compactLegacyArchives(root,root+'-backup');t.after(()=>rm(root+'-backup',{recursive:true,force:true}));
  assert.equal((await scanArchive(root)).groups.length,2);
  const index=await scanArchive(root,'second');assert.equal(index.groups.length,1);assert.equal(index.groups[0].snapshots.length,1);
  assert.deepEqual((await loadArchive(index,a.digest)).bytes,raw);
  await setOrganization(root,{kind:'labels',source:first.source,group:'Engineering',tags:['one','one','two']});
  await setOrganization(root,{kind:'sidebar',width:420});
  assert.deepEqual(await getOrganization(root),{labels:[{source:first.source,group:'Engineering',tags:['one','two'],favorite:false}],sidebarWidth:420});
  await assert.rejects(setOrganization(root,{kind:'sidebar',width:10000}));
});

test('legacy compaction preserves exact bytes, moves only verified originals, and reports physical usage',async t=>{
  const root=await mkdtemp(join(tmpdir(),'archive-compaction-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const archive=join(root,'archive'),backup=join(root,'backup');await mkdir(archive);
  const raw=Buffer.from(JSON.stringify(snapshot(),null,2)+'\n');
  await writeFile(join(archive,'legacy.json'),raw);
  await writeFile(join(archive,'invalid.json'),'{');
  const result=await compactLegacyArchives(archive,backup);
  assert.deepEqual(result,{moved:1,retained:0,invalid:1});
  const backups=await readdir(backup);assert.equal(backups.length,1);
  assert.deepEqual(await readFile(join(backup,backups[0])),raw);
  const index=await scanArchive(archive);
  assert.equal(index.groups.length,1);
  assert.deepEqual((await loadArchive(index,index.groups[0].snapshots[0].digest)).bytes,raw);
  const usage=await archiveUsage(archive);
  assert.equal(usage.observations,1);assert.equal(usage.uniqueMessages,2);assert.equal(usage.categories.legacyJSON.files,1);
  assert.ok(usage.categories.database.bytes>0);
  assert.deepEqual(await compactLegacyArchives(archive,backup),{moved:0,retained:0,invalid:1});
});

test('persistent substring index includes Japanese, punctuation and short terms; preview is not the payload',async t=>{
  const root=await mkdtemp(join(tmpdir(),'archive-search-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const s=snapshot('日本語/特殊-abc DEF');
  s.messages.m1.parts[0]={kind:'tool-result',text:JSON.stringify({tool:'test',text:'日本語/特殊-abc DEF',omitted:false}),language:null,availability:'inline'};
  const {digest}=await writeObservation(root,s);
  for(const q of ['日','日本','日本語','特殊-abc','ABC def','語/特'])assert.equal((await scanArchive(root,q)).groups.length,1,q);
  assert.equal((await scanArchive(root,'absent')).groups.length,0);
  const preview=await getObservation(root,digest,{preview:true});
  assert.equal(preview.snapshot.messages.m1.parts[0].lazy,true);
  assert.ok(!preview.snapshot.messages.m1.parts[0].text.includes('特殊'));
  const {getMessage}=await import('../src/archive-db.mjs');
  assert.deepEqual(await getMessage(root,digest,'m1'),s.messages.m1);
});
test('shared chunks do not duplicate unchanged observation prefixes',async t=>{
  const root=await mkdtemp(join(tmpdir(),'archive-chunks-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const s=snapshot();for(let i=2;i<260;i++){s.messages['m'+i]={...structuredClone(s.messages.m0),providerId:String(i)};s.activePath.push('m'+i);}
  await writeObservation(root,s);
  const changed=structuredClone(s);changed.messages.m259.parts[0].text='new';await writeObservation(root,changed);
  const db=await openStore(root);try{assert.equal(db.prepare('SELECT count(*) AS n FROM chunks').get().n,7);}finally{db.close();}
});

test('concurrent schema upgrade waits beyond the old five second busy timeout and preserves observations',{timeout:30000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'archive-migration-lock-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const initial=await writeObservation(root,snapshot());
  const db=await openStore(root,{create:true});
  try{db.exec('DROP TABLE live_frames; ALTER TABLE labels DROP COLUMN favorite; PRAGMA user_version=2;');}finally{db.close();}
  const locker=spawn(process.execPath,['--input-type=module','-e',
    "import {DatabaseSync} from 'node:sqlite';const db=new DatabaseSync(process.argv[1]);db.exec('BEGIN IMMEDIATE');console.log('locked');setTimeout(()=>{db.exec('COMMIT');db.close();},6200);",join(root,'.transcripts.sqlite3')],{stdio:['ignore','pipe','pipe']});
  const exited=once(locker,'exit');
  t.after(()=>{if(locker.exitCode===null)locker.kill();});
  const [ready]=await once(locker.stdout,'data');assert.match(ready.toString(),/locked/);
  // Independent connections see v2 until the lock is released.
  const start=performance.now();
  const [a,b]=await Promise.all([openStore(root,{create:true}),openStore(root,{create:true})]);
  try{
    assert.ok(performance.now()-start>5000);
    for(const connection of [a,b])assert.equal(connection.prepare('PRAGMA user_version').get().user_version,6);
  }finally{a.close();b.close();}
  assert.equal((await exited)[0],0);
  assert.deepEqual((await getObservation(root,initial.digest)).snapshot,snapshot());
  const check=await openStore(root);try{assert.equal(check.prepare('PRAGMA integrity_check').get().integrity_check,'ok');}finally{check.close();}
});

test('v1 migration opens before FTS rebuild, preserves original bytes and resumes search indexing',async t=>{
  const root=await mkdtemp(join(tmpdir(),'archive-deferred-index-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const {DatabaseSync}=await import('node:sqlite'),{gzipSync}=await import('node:zlib'),{createHash}=await import('node:crypto'),{semanticDigest}=await import('../../transcript-core/src/index.mjs');
  const {rebuildIndexBatch,searchIndexStatus}=await import('../src/archive-db.mjs');
  const s=snapshot('日本語 original'),digest=await semanticDigest(s);
  const db=new DatabaseSync(join(root,'.transcripts.sqlite3'));
  db.exec("CREATE TABLE messages(id INTEGER PRIMARY KEY,hash TEXT NOT NULL UNIQUE,payload BLOB NOT NULL); CREATE TABLE observations(digest TEXT PRIMARY KEY,summary TEXT NOT NULL,header BLOB NOT NULL,refs BLOB NOT NULL,original BLOB) WITHOUT ROWID; CREATE TABLE labels(provider TEXT NOT NULL,conversation_id TEXT NOT NULL,group_name TEXT NOT NULL,tags TEXT NOT NULL,PRIMARY KEY(provider,conversation_id)) WITHOUT ROWID; CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) WITHOUT ROWID; PRAGMA user_version=1;");
  const refs=Object.entries(s.messages).map(([key,m],i)=>{const raw=Buffer.from(JSON.stringify(m));db.prepare('INSERT INTO messages VALUES (?,?,?)').run(i+1,createHash('sha256').update(raw).digest('hex'),gzipSync(raw));return [key,i+1];});
  const {messages,activePath,revisions,...summary}=s;
  db.prepare('INSERT INTO observations VALUES (?,?,?,?,?)').run(digest,JSON.stringify({...summary,digest}),gzipSync(JSON.stringify({...s,messages:null})),gzipSync(JSON.stringify(refs)),null);
  db.close();
  const migrated=await openStore(root,{create:true});migrated.close();
  assert.deepEqual(await searchIndexStatus(root),{through:2,cursor:0});
  assert.equal((await scanArchive(root)).groups.length,1);
  assert.deepEqual((await getObservation(root,digest)).snapshot,s);
  await assert.rejects(scanArchive(root,'日本語'),/Search index is building/);
  const fresh=await writeObservation(root,snapshot('new message','new'));
  while(await rebuildIndexBatch(root)){}
  assert.equal(await searchIndexStatus(root),null);
  assert.equal((await scanArchive(root,'日本語 original')).groups.length,1);
  assert.deepEqual((await getObservation(root,fresh.digest)).snapshot,snapshot('new message','new'));
});

test('v5 organization migration preserves labels and independent favorite updates',async t=>{
  const root=await mkdtemp(join(tmpdir(),'archive-organization-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const {source}=snapshot();
  await setOrganization(root,{kind:'labels',source,group:'Engineering',tags:['日本語','active']});
  const db=await openStore(root,{create:true});try{db.exec('ALTER TABLE labels DROP COLUMN favorite; PRAGMA user_version=5;');}finally{db.close();}
  const migrated=await openStore(root,{create:true});migrated.close();
  assert.deepEqual((await getOrganization(root)).labels,[{source,group:'Engineering',tags:['日本語','active'],favorite:false}]);
  await setOrganization(root,{kind:'favorite',source,favorite:true});
  await setOrganization(root,{kind:'labels',source,group:' Engineering / splitcast / Capture ',tags:['active','active']});
  assert.deepEqual((await getOrganization(root)).labels,[{source,group:'Engineering/splitcast/Capture',tags:['active'],favorite:true}]);
  await setOrganization(root,{kind:'favorite',source,favorite:false});
  assert.deepEqual((await getOrganization(root)).labels,[{source,group:'Engineering/splitcast/Capture',tags:['active'],favorite:false}]);
  const other={provider:'chatgpt',conversationId:'other'};
  await setOrganization(root,{kind:'favorite',source:other,favorite:true});
  assert.deepEqual((await getOrganization(root)).labels.find(l=>l.source.conversationId==='other'),{source:other,group:'',tags:[],favorite:true});
  await assert.rejects(()=>setOrganization(root,{kind:'favorite',source,favorite:'true'}));
});
