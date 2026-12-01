import test from 'node:test';
import assert from 'node:assert/strict';
import {observeFetch} from '../src/page-observer.mjs';
const id='00000000-0000-4000-8000-000000000009';
const url='https://chatgpt.com/backend-api/conversations/'+id;
test('ordinary allowed fetch is observed without changing original promise or response',async()=>{
  const body='{"fixture":"日本語"}',response=new Response(body);
  Object.defineProperty(response,'url',{value:url});
  const promise=Promise.resolve(response),page={location:{href:'https://chatgpt.com/c/'+id},fetch:()=>promise};
  let received;const captured=new Promise(resolve=>{received=resolve;});
  const restore=observeFetch(page,received);
  assert.equal(page.fetch(url),promise);
  assert.equal(await (await promise).text(),body);
  assert.equal((await captured).response,body);
  restore();assert.equal(page.fetch(url),promise);
});

test('stream diagnostics retain only route and schema keys, not message content or request data',async()=>{
  const {eventShape,routeShape,streamShape}=await import('../src/diagnostic-probe.mjs');
  const url='https://chatgpt.com/backend-api/f/conversation?token=secret';
  const body='data: {"type":"secret-type","message":{"text":"private"},"secret-key":"private"}\n\ndata: {"p":"private","o":"private","v":"private"}\n\ndata: [DONE]\n\n';
  const response=new Response(body,{headers:{'Content-Type':'text/event-stream'}});
  Object.defineProperty(response,'url',{value:url});
  const promise=Promise.resolve(response),page={location:{href:'https://chatgpt.com/c/'+id},fetch:()=>promise};
  let finish;const done=new Promise(r=>finish=r);
  const reports=[];
  const restore=observeFetch(page,()=>assert.fail('stream is not a snapshot'),{observeStream:r=>{reports.push(r);if(r.shapes.length)finish();}});
  assert.equal(page.fetch(url,{method:'POST',body:'private request'}),promise);
  assert.equal(await (await promise).text(),body);
  await done;
  assert.equal(reports.at(-1).route,'/backend-api/f/conversation');
  assert.deepEqual(reports.at(-1).shapes,['message,type,:other','o,p,v','[DONE]']);
  assert.ok(!JSON.stringify(reports).includes('private'));assert.ok(!JSON.stringify(reports).includes('secret'));
  assert.deepEqual(eventShape({unknown:'private'}),[':other']);
  assert.equal(routeShape('https://chatgpt.com/backend-api/unknown-token'),' /backend-api/:segment'.trim());
  restore();
});

test('unrelated pending POST cannot occupy conversation stream observation',async()=>{
  const conversation='https://chatgpt.com/backend-api/f/conversation';
  const prepare='https://chatgpt.com/backend-api/f/conversation/prepare';
  const response=new Response('data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
  Object.defineProperty(response,'url',{value:conversation});
  const blocked=new Promise(()=>{}),page={location:{href:'https://chatgpt.com/c/'+id},fetch:u=>u===prepare?blocked:Promise.resolve(response)};
  let done;const observed=new Promise(r=>done=r);
  const restore=observeFetch(page,()=>{}, {observeStream:r=>{if(r.shapes.includes('[DONE]'))done(r);}});
  assert.equal(page.fetch(prepare,{method:'POST'}),blocked);
  void page.fetch(conversation,{method:'POST'});
  assert.equal((await observed).route,'/backend-api/f/conversation');restore();
});
