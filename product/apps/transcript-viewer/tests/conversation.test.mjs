import test from 'node:test';
import assert from 'node:assert/strict';
import {createConversationProjection,ProjectionLimit} from '../src/conversation.mjs';
function merge(observations){
  const projection=createConversationProjection();
  for(const observation of [...observations].sort((a,b)=>Date.parse(a.snapshot.exportedAt)-Date.parse(b.snapshot.exportedAt)))projection.append(observation);
  return projection.value();
}
function observed(digest,ids,contents,exportedAt,coverage='partial'){
  const messages=Object.fromEntries(ids.map((id,i)=>['m'+i,{providerId:id,role:'user',parts:[{kind:'markdown',text:contents[i]}]}]));
  return {digest,snapshot:{source:{provider:'chatgpt',conversationId:'c'},title:'Thread',exportedAt,capture:{method:'observed-network'},coverage:{activePath:coverage},messages,activePath:Object.keys(messages),revisions:[]}};
}
test('overlapping observations merge, updated content retains old version, disconnected paths do not splice',()=>{
  const first=observed('a',['1','2'],['old','before'],'2026-01-01');
  const second=observed('b',['2','3'],['after','new'],'2026-01-02');
  const m=merge([second,first]),text=id=>m.entities.find(e=>e.id===id).message.parts[0].text;
  assert.deepEqual(m.active.map(text),['old','after','new']);
  assert.deepEqual(m.paths[0].ids.map(text),['old','before']);
  const unrelated=observed('c',['4'],['branch'],'2026-01-03');
  const n=merge([first,second,unrelated]);
  assert.deepEqual(n.active.map(id=>n.entities.find(e=>e.id===id).message.providerId),['4']);
});
test('complete observation supersedes earlier partial prefix',()=>{
  const a=observed('a',['1','2'],['a','b'],'2026-01-01');
  const b=observed('b',['2','3'],['b','c'],'2026-01-02','observed-complete');
  const m=merge([a,b]);
  assert.equal(m.active.length,2);
  assert.equal(m.entities.length,3);
});

test('incremental append equals rebuild, retains unique versions and ignores duplicate observations',()=>{
  const a=observed('a',['1','2'],['first','second'],'2026-01-01');
  const b=observed('b',['2','3'],['second','third'],'2026-01-02');
  const projection=createConversationProjection();
  projection.append(a);projection.append(a);projection.append(b);
  assert.deepEqual(projection.value(),merge([a,b]));
  assert.equal(projection.value().entities.length,3);
  assert.throws(()=>createConversationProjection({maxBytes:1}).append(a),ProjectionLimit);
  const other=observed('c',['4'],['different conversation'],'2026-01-03');
  other.snapshot.source={provider:'chatgpt',conversationId:'other'};
  assert.throws(()=>projection.append(other),/identity/);
});

test('stream segments retain archived history and later complete observations supersede the derived segment',()=>{
  const a=observed('a',['1','2'],['a','b'],'2026-01-01','observed-complete');
  const b=observed('b',['3','4'],['test','response'],'2026-01-02');b.snapshot.capture.method='observed-stream';
  const projection=createConversationProjection();projection.append(a);projection.append(b);
  let m=projection.value(),ids=()=>m.active.map(id=>m.entities.find(e=>e.id===id).message.providerId);
  assert.deepEqual(ids(),['1','2','3','4']);assert.equal(m.paths[1].label,'Observed stream segment');
  projection.append(observed('c',['1','2','3','4'],['a','b','test','response'],'2026-01-03','observed-complete'));m=projection.value();
  assert.deepEqual(ids(),['1','2','3','4']);
});

test('later completed stream version updates a stream-owned message without duplicating it',()=>{
  const a=observed('a',['1'],['old'],'2026-01-01','observed-complete');
  const b=observed('b',['2'],['first'],'2026-01-02');b.snapshot.capture.method='observed-stream';
  const c=observed('c',['2'],['completed'],'2026-01-03');c.snapshot.capture.method='observed-stream';
  const result=merge([a,b,c]);
  assert.deepEqual(result.active.map(id=>result.entities.find(e=>e.id===id).message.parts[0].text),['old','completed']);
  assert.equal(result.paths.length,3);
});

test('a delayed GET prefix cannot erase a committed stream suffix',()=>{
  const a=observed('a',['1'],['old'],'2026-01-01','observed-complete');
  const b=observed('b',['2'],['new'],'2026-01-02');b.snapshot.capture.method='observed-stream';
  const stale=observed('c',['1'],['old'],'2026-01-03','observed-complete');
  const m=merge([a,b,stale]);assert.deepEqual(m.active.map(id=>m.entities.find(e=>e.id===id).message.providerId),['1','2']);
});
