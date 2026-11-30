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
