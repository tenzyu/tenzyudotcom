import test from 'node:test';
import assert from 'node:assert/strict';
import {acquireHistory} from '../src/acquire.mjs';
function fixture(cursors){
  let time=0,index=0,reads=0;
  const scrolls=[];
  const dom={conversationId:'fixture',rows:[{id:'latest'}]};
  const session={summary:()=>({inflight:0,omitted:0}),historyCursor:()=>cursors[index]};
  const options={session,check(){},now:()=>time,pause:async ms=>{time+=ms;},
    scroll:async direction=>{scrolls.push(direction);if(direction==='oldest'&&index<cursors.length-1)index++;return true;},
    readDom:async()=>{reads++;return dom;}};
  return {options,dom,scrolls,reads:()=>reads};
}
test('already complete observation exports without scroll or delay',async()=>{
  const f=fixture([null]);
  assert.equal(await acquireHistory(f.options),f.dom);
  assert.deepEqual(f.scrolls,[]);
  assert.equal(f.reads(),1);
});
test('history acquisition follows each missing cursor then restores latest',async()=>{
  const f=fixture(['page-2','page-1',null]);
  assert.equal(await acquireHistory(f.options),f.dom);
  assert.deepEqual(f.scrolls,['oldest','oldest','latest']);
  assert.equal(f.reads(),1);
});
test('stalled pagination never reads or exports incomplete DOM',async()=>{
  const f=fixture(['page-2']);
  await assert.rejects(acquireHistory(f.options),/pagination stalled/);
  assert.equal(f.reads(),0);
  assert.equal(f.scrolls.at(-1),'latest');
});
test('capture loss aborts rather than attempting to save',async()=>{
  const f=fixture([null]);
  f.options.session.summary=()=>({inflight:0,omitted:1,lastFailure:'byte-limit'});
  await assert.rejects(acquireHistory(f.options),/byte-limit/);
  assert.equal(f.reads(),0);
});
test('cancelled acquisition does not touch page or export',async()=>{
  const f=fixture(['page-2']);
  f.options.check=()=>{throw new Error('cancelled');};
  await assert.rejects(acquireHistory(f.options),/cancelled/);
  assert.deepEqual(f.scrolls,[]);
});
