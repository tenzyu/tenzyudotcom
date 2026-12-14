import test from 'node:test';
import assert from 'node:assert/strict';
import {observeNetwork} from '../src/page-observer.mjs';
const id='00000000-0000-4000-8000-000000000009';
const url='https://chatgpt.com/backend-api/conversations/'+id;
test('ordinary allowed fetch is observed without changing original promise or response',async()=>{
  const body='{"fixture":"日本語"}',response=new Response(body);
  Object.defineProperty(response,'url',{value:url});
  const promise=Promise.resolve(response),page={location:{href:'https://chatgpt.com/c/'+id},fetch:()=>promise};
  let received;const captured=new Promise(resolve=>{received=resolve;});
  const restore=observeNetwork(page,received);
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
  const restore=observeNetwork(page,()=>assert.fail('stream is not a snapshot'),{observeStream:r=>{reports.push(r);if(r.shapes.length)finish();}});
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
  const restore=observeNetwork(page,()=>{}, {observeStream:r=>{if(r.shapes.includes('[DONE]'))done(r);}});
  assert.equal(page.fetch(prepare,{method:'POST'}),blocked);
  void page.fetch(conversation,{method:'POST'});
  assert.equal((await observed).route,'/backend-api/f/conversation');restore();
});

test('known XHR response uses the same admission as Fetch; unknown bodies are never read',async()=>{
  const secret='secret-token-private',unknown='https://chatgpt.com/backend-api/'+secret+'?token='+secret;
  let reads=0,received=[];
  class XHR extends EventTarget{
    open(method,url){this.method=method;this.responseURL=url;}
    getResponseHeader(){return 'application/json';}
    get responseText(){reads++;return '{"fixture":"XHR"}';}
    send(){this.status=200;this.responseType='';this.dispatchEvent(new Event('loadend'));}
  }
  const originalOpen=XHR.prototype.open,originalSend=XHR.prototype.send;
  const page={location:{href:'https://chatgpt.com/c/'+id},XMLHttpRequest:XHR,document:{readyState:'interactive'},
    performance:{now:()=>10,getEntriesByType:()=>[
      {name:url,initiatorType:'fetch',startTime:1},
      {name:unknown,initiatorType:'xmlhttprequest',startTime:20},
      {name:'https://evil.invalid/'+secret,initiatorType:'fetch',startTime:1}
    ]},fetch:u=>{
      const response=new Response('private unknown body',{headers:{'Content-Type':'application/json'}});
      Object.defineProperty(response,'url',{value:u});
      response.clone=()=>{assert.fail('unknown response body must not be cloned');};
      return Promise.resolve(response);
    }};
  const restore=observeNetwork(page,r=>received.push(r));
  const first=new XHR();first.open('GET',url);first.send();
  const rejected=new XHR();rejected.open('GET',url+'?unknown='+secret);rejected.send();
  const other=new XHR();other.open('GET',unknown);other.send();
  await page.fetch(unknown);await new Promise(r=>setImmediate(r));
  const report=restore.report();
  assert.equal(received.length,1);
  assert.equal(received[0].response,'{"fixture":"XHR"}');assert.equal(reads,1);
  assert.equal(report.summary.counts['xhr-seen'],3);
  assert.equal(report.summary.counts['fetch-seen'],1);
  assert.equal(report.summary.counts['query-rejected'],1);
  assert.equal(report.summary.counts['endpoint-rejected'],2);
  assert.equal(report.summary.counts.captured,1);
  assert.equal(report.summary.priorFetch,1);assert.equal(report.summary.afterXHR,1);
  assert.equal(report.summary.xhrHook,true);
  assert.ok(!JSON.stringify(report).includes(secret));
  assert.ok(!JSON.stringify(report).includes(id));
  restore();assert.equal(XHR.prototype.open,originalOpen);assert.equal(XHR.prototype.send,originalSend);
  assert.equal(restore.report().summary.xhrHook,false);
});
test('known response rejection is distinguishable from no request, without touching body',async()=>{
  const response=new Response('must not be read',{status:403});
  Object.defineProperty(response,'url',{value:url});
  response.clone=()=>assert.fail('rejected body must not be cloned');
  const promise=Promise.resolve(response),page={location:{href:'https://chatgpt.com/c/'+id},fetch:()=>promise};
  const restore=observeNetwork(page,()=>assert.fail('rejected response'));
  assert.equal(page.fetch(url),promise);await promise;await new Promise(r=>setImmediate(r));
  assert.equal(restore.report().summary.counts['response-rejected'],1);
  assert.equal(restore.report().summary.counts.captured,0);restore();
});
