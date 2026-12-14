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

const idsOf=m=>m.active.map(id=>m.entities.find(e=>e.id===id).message.providerId);
const window=(digest,ids,day,coverage='partial')=>observed(digest,ids,ids,'2026-01-'+String(day).padStart(2,'0'),coverage);
const stream=(digest,ids,day)=>{const s=window(digest,ids,day);s.snapshot.capture.method='observed-stream';return s;};

test('a partial branch keeps the observed common ancestry, not the superseded suffix',()=>{
  const a=window('a',['root','u1','a1','old-u','old-a'],1,'observed-complete');
  const b=window('b',['u1','a1','new-u','new-a'],2);
  const m=merge([a,b]);
  assert.deepEqual(idsOf(m),['root','u1','a1','new-u','new-a']);
  assert.deepEqual(m.paths[0].ids.map(id=>m.entities.find(e=>e.id===id).message.providerId),['root','u1','a1','old-u','old-a']);
});

test('revisiting an archived branch recovers ancestry across all observations, not just the current path',()=>{
  const a=window('a',['root','a','b'],1,'observed-complete');
  const b=window('b',['b','c','d'],2);
  const disconnected=window('c',['elsewhere'],3);
  const latest=window('d',['d','e'],4);
  assert.deepEqual(idsOf(merge([a,b,disconnected,latest])),['root','a','b','c','d','e']);
});

test('a short partial GET does not drop the prefix or a newer committed stream suffix',()=>{
  const a=window('a',['root','a','b','c'],1,'observed-complete');
  const b=stream('b',['u','reply'],2);
  const c=window('c',['b','c'],3);
  assert.deepEqual(idsOf(merge([a,b,c])),['root','a','b','c','u','reply']);
});

test('network tool activity can refine sparse stream chronology without losing earlier messages',()=>{
  const a=window('a',['root','a'],1,'observed-complete');
  const b=stream('b',['u','reply'],2);
  const c=stream('c',['next-u','next-a'],3);
  const d=window('d',['u','tool','reply','next-u','tool2','next-a'],4);
  assert.deepEqual(idsOf(merge([a,b,c,d])),['root','a','u','tool','reply','next-u','tool2','next-a']);
});

test('a known direct parent can bridge disjoint windows; an unknown parent cannot',()=>{
  const a=window('a',['root','a'],1,'observed-complete');
  const b=window('b',['b','c'],2);b.snapshot.messages.m0.parentProviderId='a';
  assert.deepEqual(idsOf(merge([a,b])),['root','a','b','c']);
  b.snapshot.messages.m0.parentProviderId='missing';
  assert.deepEqual(idsOf(merge([a,b])),['b','c']);
});

test('conflicting predecessor evidence stops reconstruction rather than fabricating a branch',()=>{
  const a=window('a',['root','a','shared'],1,'observed-complete');
  const b=window('b',['other','shared'],2);
  const c=window('c',['shared','tail'],3);
  assert.deepEqual(idsOf(merge([a,b,c])),['shared','tail']);
});

test('network root evidence overrides stream chronology and complete observations replace branches',()=>{
  const a=window('a',['root','a'],1,'observed-complete');
  const b=stream('b',['new-root','new-a'],2);
  const c=window('c',['new-root','new-a'],3,'observed-complete');
  const d=window('d',['new-a','tail'],4);
  assert.deepEqual(idsOf(merge([a,b,c,d])),['new-root','new-a','tail']);
});

test('a predecessor cycle does not duplicate messages or invent a prefix',()=>{
  const a=window('a',['x','y'],1);
  const b=window('b',['y','x','z'],2);
  const c=window('c',['z','tail'],3);
  assert.deepEqual(idsOf(merge([a,b,c])),['z','tail']);
});

test('revisions are retained but not used as active-path ancestry',()=>{
  const a=window('a',['root','a'],1,'observed-complete');
  a.snapshot.messages.r1={providerId:'revision-root',role:'user',parts:[]};
  a.snapshot.messages.r2={providerId:'shared',role:'user',parts:[]};
  a.snapshot.revisions=[{anchorMessageId:'m0',paths:[['r1','r2']]}];
  const b=window('b',['shared','tail'],2);
  const m=merge([a,b]);
  assert.deepEqual(idsOf(m),['shared','tail']);assert.equal(m.paths.length,3);
});

test('historical recovery uses the latest observed payload and preserves original versions',()=>{
  const a=window('a',['root','a','b'],1,'observed-complete');
  const b=window('b',['a','b'],2);b.snapshot.messages.m0.parts[0].text='updated';
  const c=window('c',['b','c'],3);
  const m=merge([a,b,c]);
  const text=id=>m.entities.find(e=>e.id===id).message.parts[0].text;
  assert.deepEqual(m.active.map(text),['root','updated','b','c']);
  assert.deepEqual(m.paths[0].ids.map(text),['root','a','b']);
});

test('a more detailed network observation refines a predecessor edge without truncating history',()=>{
  const a=window('a',['root','answer','activity','tail'],1,'observed-complete');
  const b=window('b',['root','answer','inserted','activity','tail'],2,'observed-complete');
  const c=window('c',['tail','new'],3);
  assert.deepEqual(idsOf(merge([a,b,c])),['root','answer','inserted','activity','tail','new']);
});

test('a later bridge resolves incomparable predecessor observations when their order becomes known',()=>{
  const a=window('a',['root','a','shared'],1,'observed-complete');
  const b=window('b',['b','shared'],2);
  const c=window('c',['a','b'],3);
  const d=window('d',['shared','tail'],4);
  assert.deepEqual(idsOf(merge([a,b,c,d])),['root','a','b','shared','tail']);
});

test('a coarser observation does not discard a uniquely ordered predecessor refinement',()=>{
  const a=window('a',['root','a','b','shared'],1,'observed-complete');
  const b=window('b',['root','a','shared'],2,'observed-complete');
  const c=window('c',['shared','tail'],3);
  assert.deepEqual(idsOf(merge([a,b,c])),['root','a','b','shared','tail']);
});

test('a disconnected cyclic predecessor group cannot be ignored to manufacture a unique branch',()=>{
  const a=window('a',['x','y','shared'],1);
  const b=window('b',['y','x','shared'],2);
  const c=window('c',['other','shared'],3);
  const d=window('d',['shared','tail'],4);
  assert.deepEqual(idsOf(merge([a,b,c,d])),['shared','tail']);
});

test('hundreds of consistent order refinements preserve a long recovered prefix',()=>{
  const dense=Array.from({length:1025},(_,i)=>'event-'+i);
  const sparse=dense.filter((_,i)=>i%2===0);
  const a=window('a',sparse,1,'observed-complete');
  const b=window('b',dense,2,'observed-complete');
  const c=window('c',[dense.at(-1),'tail'],3);
  assert.deepEqual(idsOf(merge([a,b,c])),[...dense,'tail']);
});

test('a partial GET with a coarser interior preserves uniquely ordered archived events',()=>{
  const a=window('a',['root','a','tool','b','old'],1,'observed-complete');
  const b=window('b',['a','b','new'],2);
  assert.deepEqual(idsOf(merge([a,b])),['root','a','tool','b','new']);
});

test('several interior refinements and an aligned stream suffix survive a partial GET',()=>{
  const a=window('a',['root','a','tool1','b','tool2','c'],1,'observed-complete');
  const b=stream('b',['u','reply'],2);
  const c=window('c',['a','b','c'],3);
  assert.deepEqual(idsOf(merge([a,b,c])),['root','a','tool1','b','tool2','c','u','reply']);
});

test('incomparable interior predecessors remain unresolved; never insert both branches',()=>{
  const a=window('a',['root','a','x','b'],1,'observed-complete');
  const b=window('b',['a','y','b'],2);
  const c=window('c',['a','b','tail'],3);
  assert.deepEqual(idsOf(merge([a,b,c])),['root','a','b','tail']);
});

test('an observed-complete replacement stays authoritative even when a prior observation was denser',()=>{
  const a=window('a',['root','a','tool','b'],1,'observed-complete');
  const b=window('b',['root','a','b'],2,'observed-complete');
  assert.deepEqual(idsOf(merge([a,b])),['root','a','b']);
});
