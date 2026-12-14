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
test('ambiguous anchors remain raw; competing valid intervals remain readable',()=>{
  assert.deepEqual(recoverRenderedExcerpts([u1,u2],[obs('repeat',[prompt1,first,prompt1,prompt2,second].join('\n'))]),[]);
  assert.deepEqual(recoverRenderedExcerpts([u2,u1],[complete]),[]);
  assert.deepEqual(recoverRenderedExcerpts([u2],[complete]),[]);
  assert.deepEqual(recoverRenderedExcerpts([u1,u2],[complete],[u1,u2,entry('branch','user',prompt1)]),[]);
  const conflict=obs('conflict',[prompt1,'Different branch.',prompt2,'Other response.',footer].join('\n'));
  const result=recoverRenderedExcerpts([u1,u2],[complete,conflict]);
  assert.equal(result.length,2);
  assert.ok(result.every(r=>r.identity==='unverified'&&r.variantCount===2&&r.alternatives.length===1));
  assert.deepEqual(result,recoverRenderedExcerpts([u1,u2],[conflict,complete]));
  for(const [i,expected] of [first,second].entries())
    assert.ok([result[i],...result[i].alternatives].some(r=>r.text===expected));
});
test('canonical content wins without discarding raw observations',()=>{
  const entries=[u1,entry('a1','assistant',first),u2,entry('a2','assistant',second)];
  assert.deepEqual(recoverRenderedExcerpts(entries,[complete]),[]);
  const evidence=recoverRenderedExcerpts([u1,u2],[complete]);
  assert.equal(evidenceForTimeline(entries,evidence).size,0);
});

test('partial, incompatible and repeated observations cannot remove a recovered turn',()=>{
  const partial=obs('partial',[prompt1,first.slice(0,12),prompt2,'Review complete.',footer].join('\n\n'));
  const variants=[partial,complete,obs('noise',[prompt1,first,prompt2,'Other observed text',footer].join('\n\n'))];
  const result=recoverRenderedExcerpts([u1,u2],variants);
  assert.equal(result.length,2);
  assert.equal(result[0].text,first);
  assert.equal(result[1].text,second);
  assert.deepEqual(result,recoverRenderedExcerpts([u1,u2],[...variants].reverse()));
  assert.equal(evidenceForTimeline([u1,u2],result).size,2);
});
