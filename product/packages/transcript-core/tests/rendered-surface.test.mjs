import test from 'node:test';
import assert from 'node:assert/strict';
import {validateArtifact} from '../src/presentation-artifact.mjs';
import {renderedSurfaceText,validateRenderedTail,renderedExcerptPresentation} from '../src/rendered-surface.mjs';
import {recoverRenderedExcerpts} from '../src/rendered-recovery.mjs';
const n=(tag,children,attrs={})=>[tag,attrs,children];
const prompt1='What next?',prompt2='Proceed';
const response=n('section',[
  n('h2',['Results']),
  n('p',['Commit ',n('code',['abc123']),': ',n('strong',['verified']),'.']),
  n('div',[n('div',[n('small',['Accepted']),n('div',['16'],{'data-size':'metric'})]),n('div',[n('small',['Deferred']),n('div',['45'],{'data-size':'metric'})])],{'data-layout':'grid-2','data-surface':'card'}),
  n('table',[n('thead',[n('tr',[n('th',['Metric']),n('th',['Count'])])]),n('tbody',[n('tr',[n('td',['Resources']),n('td',['358'])])])]),
  n('p',[n('a',['Review PR'],{href:'https://example.com/review'})]),
  n('pre',[n('code',['git status\n\n  git diff'])])
]);
const second=n('section',[n('h3',['Next action']),n('ol',[n('li',['Review source']),n('li',['Verify tests'])]),n('p',['日本語 ',n('em',['保持'])])]);
const artifact={version:1,node:n('div',[n('div',[prompt1]),response,n('div',[prompt2]),second,n('div',['ChatGPT は間違えることがあります。ワークスペースのデータはモデルのトレーニングに使用されません。'])])};
const tail={presentation:artifact,text:renderedSurfaceText(artifact),truncated:false};
const user=(id,prompt)=>({id,message:{providerId:id,role:'user',createdAt:null,parts:[{kind:'markdown',text:prompt,availability:'inline'}]}});
const entries=[user('u1',prompt1),user('u2',prompt2)];
test('text is a projection of the same structure, not a separate source of truth',()=>{
  assert.deepEqual(validateRenderedTail(tail),tail);
  assert.throws(()=>validateRenderedTail({...tail,text:tail.text+' tampered'}),/differs/);
  assert.ok(!tail.text.includes('ワークスペース'));
  const excerpt=renderedSurfaceText({version:1,node:response}),selected=renderedExcerptPresentation(artifact,excerpt);
  assert.deepEqual(selected.node,n('div',[response]));
  assert.equal(renderedSurfaceText(selected),excerpt);
  assert.equal(renderedExcerptPresentation(artifact,'nonexistent'),null);
  const repeated={version:1,node:n('div',[response,response])};
  assert.equal(renderedExcerptPresentation(repeated,excerpt),null);
});
test('recovery preserves actual table, code, grid and link, prefers equivalent rich evidence over old text',()=>{
  const old={key:'legacy',text:tail.text,observedAt:'2026-01-01T00:00:00Z'};
  const rich={...old,key:'rich',presentation:artifact};
  const result=recoverRenderedExcerpts(entries,[old,rich]);
  assert.equal(result.length,2);
  assert.ok(result.every(r=>r.sourceObservation==='rich'&&r.presentation&&r.identity==='unverified'));
  assert.deepEqual(result[0].presentation.node,n('div',[response]));
  assert.deepEqual(result[1].presentation.node,n('div',[second]));
  assert.equal(result[0].boundary,'next-known-prompt');
  assert.equal(result[1].boundary,'tail-end-unverified');
  assert.ok(!JSON.stringify(result).includes('ワークスペース'));
});
test('structured archive remains inert: only semantic tokens and navigation links are accepted',()=>{
  for(const [tag,attrs] of [['a',{href:'javascript:alert(1)'}],['a',{href:'https://u:p@example.com'}],['div',{style:'display:none'}],['div',{'data-layout':'grid-100'}],['div',{onclick:'alert(1)'}],['img',{src:'https://example.com'}]])
    assert.throws(()=>validateArtifact({version:1,node:n(tag,['bad'],attrs)}));
});
test('line projection retains breaks and inline ordering without interpreting Markdown syntax',()=>{
  const x={version:1,node:n('div',[n('p',['a',n('br',[]),'b']),n('p',['literal **text** ',n('strong',['actual bold'])])])};
  assert.equal(renderedSurfaceText(x),'a\n\nb\n\nliteral **text** actual bold');
});

test('legacy text plus a changed structured recapture must not erase either response',()=>{
  const old={key:'legacy',text:tail.text.replace('Results','Results from earlier capture').replace('Next action','Next action (earlier)'),observedAt:'2026-01-01T00:00:00Z'};
  const rich={key:'rich',text:tail.text,presentation:artifact,observedAt:'2026-01-02T00:00:00Z'};
  const result=recoverRenderedExcerpts(entries,[old,rich]);
  assert.equal(result.length,2);
  assert.ok(result.every(r=>r.sourceObservation==='rich'&&r.presentation&&r.variantCount===2&&r.alternatives[0].sourceObservation==='legacy'));
  assert.deepEqual(result,recoverRenderedExcerpts(entries,[rich,old]));
});
test('identical response text in distinct anchored intervals preserves each actual subtree',()=>{
  const repeated={version:1,node:n('div',[n('p',[prompt1]),n('h2',['Same answer']),n('p',[prompt2]),n('strong',['Same answer'])])};
  const text=renderedSurfaceText(repeated);
  const result=recoverRenderedExcerpts(entries,[{key:'repeated',text,presentation:repeated,observedAt:'2026-01-01T00:00:00Z'}]);
  assert.equal(result.length,2);
  assert.deepEqual(result[0].presentation.node,n('div',[n('h2',['Same answer'])]));
  assert.deepEqual(result[1].presentation.node,n('div',[n('strong',['Same answer'])]));
});
