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
  assert.equal((await scanArchive(root)).groups.length,2);
  const index=await scanArchive(root,'second');assert.equal(index.groups.length,1);assert.equal(index.groups[0].snapshots.length,1);
  assert.deepEqual((await loadArchive(index,a.digest)).bytes,raw);
  await setOrganization(root,{kind:'labels',source:first.source,group:'Engineering',tags:['one','one','two']});
  await setOrganization(root,{kind:'sidebar',width:420});
  assert.deepEqual(await getOrganization(root),{labels:[{source:first.source,group:'Engineering',tags:['one','two']}],sidebarWidth:420});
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
