import test from 'node:test';
import assert from 'node:assert/strict';
import {presentationCandidates} from '../src/presentation-collector.mjs';

const block=n=>'<card><text>Unique heading '+n+'</text><text>Distinct metric '+n+'</text><text>Evidence label '+n+'</text></card>';
const rich=Array.from({length:16},(_,i)=>block(i)).join('\n');
const snapshot=(text,providerId='provider-1',partsBefore=[])=>({
  activePath:['m0'],messages:{m0:{providerId,role:'assistant',
    parts:[...partsBefore,{kind:'markdown',availability:'inline',text}]}}
});

test('many rich blocks in a large part retain only bounded content identities',async()=>{
  const text='日本語'+('x'.repeat(1024*1024))+'\n'+rich;
  const candidates=await presentationCandidates(snapshot(text));
  assert.equal(candidates.length,16);
  assert.equal(new Set(candidates.map(b=>b.key)).size,16);
  assert.equal(new Set(candidates.map(b=>b.key.split(':')[0])).size,1);
  for(const b of candidates){
    assert.match(b.key,/^[a-f0-9]{64}:[0-9]+$/);
    assert.ok(b.key.length<=70);
    assert.ok(!b.key.includes('日本語'));
    assert.ok(!Object.values(b).includes(text));
  }
  assert.ok(candidates.reduce((sum,b)=>sum+b.key.length,0)<1200);
});

test('block identity is stable across snapshots and changes with source revision, message or part',async()=>{
  const original=await presentationCandidates(snapshot(rich));
  const relabeled=snapshot(rich);relabeled.messages.m1=relabeled.messages.m0;
  delete relabeled.messages.m0;relabeled.activePath=['m1'];
  const next=await presentationCandidates(relabeled);
  assert.deepEqual(next.map(b=>b.key),original.map(b=>b.key));
  assert.ok(next.every(b=>b.messageId==='m1'));
  for(const changed of [snapshot(rich+'\nrevision'),snapshot(rich,'provider-2'),
    snapshot(rich,'provider-1',[{kind:'code',availability:'inline',text:'skip'}])]){
    const result=await presentationCandidates(changed);
    assert.equal(result.length,16);
    assert.ok(result.every(b=>!original.some(old=>old.key===b.key)));
  }
  const a=await presentationCandidates(snapshot('\ud800\n'+rich));
  const b=await presentationCandidates(snapshot('\ufffd\n'+rich));
  assert.notEqual(a[0].key,b[0].key);
});

test('duplicate anchors remain inadmissible across the entire snapshot',async()=>{
  const value=snapshot(rich);
  value.activePath.push('m1');value.messages.m1={...value.messages.m0,providerId:'provider-2'};
  assert.deepEqual(await presentationCandidates(value),[]);
});
