import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileLive} from '../src/live-projection.mjs';
const e=(id,role,text)=>({id:'e'+id,message:{providerId:id,role,parts:[{kind:'markdown',text,availability:'inline'}]}});
const old=[e('1','user','test3'),e('2','assistant','test3 正常受信。')];
const frame=(rows,source='observed-stream',text)=>({rows,source,generating:false,...(text?{renderedTail:{text,truncated:false}}:{})});
test('identified update extends durable timeline and disappears on commit without duplication',()=>{
  const r={id:'3',role:'user',text:'test4'},a={id:'4',role:'assistant',text:'test4 正常受信。'};
  const first=reconcileLive(old,frame([r,a]));assert.equal(first.pending,2);assert.deepEqual(first.entries.map(x=>x.message.providerId),['1','2','3','4']);
  const saved=[...old,e('3','user',r.text),e('4','assistant',a.text)];
  const next=reconcileLive(saved,frame([r,a]));assert.equal(next.pending,0);assert.equal(next.entries,saved);
});
test('anonymous browser tail uses unique ordered anchor, never duplicates history',()=>{
  const f=frame([],'observed-network','old text test3 test3 正常受信。 test4 test4 正常受信。');
  assert.equal(reconcileLive(old,f).tail,'test4 test4 正常受信。');
  const saved=[...old,e('3','user','test4'),e('4','assistant','test4 正常受信。')];
  assert.equal(reconcileLive(saved,f).tail,'');
  assert.equal(reconcileLive(old,frame([],'observed-network','test3 test3 正常受信。 test3 test3 正常受信。')).state,'unaligned');
  assert.equal(reconcileLive(old,frame([],'observed-network','earlier message')).tail,'');
});
test('stale GET, unrelated history and historical paths cannot extend current view',()=>{
  assert.equal(reconcileLive(old,frame([{id:'0',role:'assistant',text:'earlier'}],'observed-network')).pending,0);
  assert.equal(reconcileLive(old,frame([{id:'3',role:'assistant',text:'new'}]),{allow:false}).pending,0);
  assert.equal(reconcileLive(old,frame([{id:'3',role:'assistant',text:'other branch'}]),{known:[...old,e('3','assistant','other branch')]}).pending,0);
});

test('anonymous tail preserves original paragraph boundaries and repeated anchors fail closed',()=>{
  const f=frame([],'observed-network','test3\n\ntest3 正常受信。\n\ntest4\n\nresponse line 1\nline 2');
  assert.equal(reconcileLive(old,f).tail,'test4\n\nresponse line 1\nline 2');
  assert.equal(reconcileLive(old,frame([],'observed-network','prefix-test3 test3 正常受信。 extra')).tail,'');
});
