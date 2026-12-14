import test from 'node:test';
import assert from 'node:assert/strict';
import {recoverRenderedExcerpts} from '../src/rendered-recovery.mjs';
import {evidenceAfterPrompt,evidenceForTimeline} from '../src/rendered-evidence.mjs';
const prompt1='What should we do next?',prompt2='Proceed with it';
const footer='ChatGPT は間違えることがあります。ワークスペースのデータはモデルのトレーニングに使用されません。';
const entry=(id,role,text)=>({id,message:{providerId:id,role,createdAt:null,parts:[{kind:'markdown',text,availability:'inline'}]}});
const u1=entry('u1','user',prompt1),u2=entry('u2','user',prompt2);
const obs=(key,text)=>({key,text,observedAt:'2026-12-14T00:00:00Z',truncated:false});
const first='We should finish the evidence review.';
const second='Review complete.\n\n15 records verified.';
const complete=obs('complete',[prompt1,first,prompt2,second,footer].join('\n\n'));
test('two missing responses recover from independently durable rendered observations',()=>{
  const transient=obs('transient',[prompt1,first,prompt2,'思考中',footer].join('\n\n'));
  const entries=[u1,u2];
  const result=recoverRenderedExcerpts(entries,[transient,complete]);
  assert.deepEqual(result.map(r=>[r.anchorId,r.text,r.boundary,r.identity]),[
    ['u1',first,'next-known-prompt','unverified'],['u2',second,'tail-end-unverified','unverified']]);
  assert.equal(result[1].sourceObservation,'complete');
  assert.equal(evidenceForTimeline(entries,result).size,2);
  assert.equal(evidenceAfterPrompt(prompt2+'\n思考中\n'+footer,prompt2),null);
  assert.equal(evidenceForTimeline(entries,[{anchorId:'u2',prompt:prompt2,text:'思考中\n'+footer}]).size,0);
});
test('repeated, reversed, unanchored or competing variants remain raw',()=>{
  assert.deepEqual(recoverRenderedExcerpts([u1,u2],[obs('repeat',[prompt1,first,prompt1,prompt2,second].join('\n'))]),[]);
  assert.deepEqual(recoverRenderedExcerpts([u2,u1],[complete]),[]);
  assert.deepEqual(recoverRenderedExcerpts([u2],[complete]),[]);
  assert.deepEqual(recoverRenderedExcerpts([u1,u2],[complete],[u1,u2,entry('branch','user',prompt1)]),[]);
  const conflict=obs('conflict',[prompt1,'Different branch.',prompt2,'Other response.',footer].join('\n'));
  assert.deepEqual(recoverRenderedExcerpts([u1,u2],[complete,conflict]),[]);
});
test('canonical content wins without discarding raw observations',()=>{
  const entries=[u1,entry('a1','assistant',first),u2,entry('a2','assistant',second)];
  assert.deepEqual(recoverRenderedExcerpts(entries,[complete]),[]);
  const evidence=recoverRenderedExcerpts([u1,u2],[complete]);
  assert.equal(evidenceForTimeline(entries,evidence).size,0);
});
