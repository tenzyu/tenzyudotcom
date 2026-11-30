import test from 'node:test';
import assert from 'node:assert/strict';
import {createAutoArchive} from '../src/auto-archive.mjs';
import {createOutbox} from '../src/archive-outbox.mjs';
import {semanticDigest} from '../../../packages/transcript-core/src/index.mjs';
const cid='00000000-0000-4000-8000-000000000009',other='00000000-0000-4000-8000-000000000008';
const mid='00000000-0000-4000-8000-000000000001';
const row=(id,text)=>({id,role:'user',parts:[{kind:'markdown',text,language:null,availability:'inline'}]});
function fixture(){
  let url='https://chatgpt.com/c/'+cid,rows=[row(mid,'one')],saved=[];
  const archive=createAutoArchive({url:()=>url,read:()=>({conversationId:url.split('/').at(-1),title:'Fixture',rows}),
    enqueue:async s=>{saved.push(s);return semanticDigest(s);}});
  return {archive,saved,setRows:v=>{rows=v;},navigate:id=>{url='https://chatgpt.com/c/'+id;}};
}
test('opening, unchanged rendering, and same-ID text update create only distinct versions',async()=>{
  const f=fixture();
  await f.archive.reconcile();await f.archive.reconcile();
  f.setRows([row(mid,'two')]);await f.archive.reconcile();await f.archive.reconcile();
  assert.deepEqual(f.saved.map(s=>s.messages.m0.parts[0].text),['one','two']);
  assert.ok(f.saved.every(s=>s.coverage.activePath==='partial'));
});
test('SPA navigation never assigns known old message IDs to new conversation',async()=>{
  const f=fixture();await f.archive.reconcile();f.navigate(other);
  assert.equal(await f.archive.reconcile(),null);
  f.setRows([row('new','new chat')]);await f.archive.reconcile();
  assert.deepEqual(f.saved.map(s=>s.source.conversationId),[cid,other]);
});
test('ordinary initial response produces complete network snapshot, later DOM update remains partial',async()=>{
  const f=fixture();
  const response={conversation_id:cid,title:'Fixture',current_node:mid,messages:[{id:mid,author:{role:'user'},channel:null,
    recipient:'all',content:{content_type:'text',parts:['one']},metadata:{}}],
    page_info:{start_cursor:mid,end_cursor:mid,has_previous_page:false,has_next_page:false}};
  assert.equal(f.archive.receive({url:'https://chatgpt.com/backend-api/conversations/'+cid,method:'GET',status:200,response:JSON.stringify(response)}),true);
  await f.archive.reconcile();await f.archive.reconcile();
  f.setRows([row(mid,'edited')]);await f.archive.reconcile();
  assert.deepEqual(f.saved.map(s=>s.coverage.activePath),['observed-complete','partial']);
  assert.deepEqual(f.saved.map(s=>s.messages.m0.parts[0].text),['one','edited']);
});
test('outbox retains failed delivery across recreation, drops only acknowledged content, deduplicates',async()=>{
  const f=fixture();await f.archive.reconcile();const snapshot=f.saved[0];
  const storage=new Map();
  const options={get:async(k,d)=>storage.get(k)??d,set:async(k,v)=>storage.set(k,v),remove:async k=>storage.delete(k),keys:async()=>[...storage.keys()]};
  const failed=createOutbox({...options,deliver:async()=>{throw Error('offline');}});
  await failed.enqueue(snapshot);await failed.enqueue({...snapshot,id:'different'});
  assert.equal(await failed.count(),1);await assert.rejects(failed.flush(),/offline/);
  const restarted=createOutbox({...options,deliver:async body=>({ok:true,digest:await semanticDigest(JSON.parse(body))})});
  await restarted.flush();assert.equal(await restarted.count(),0);
});

test('navigation through a non-conversation retains previous DOM ownership fence',async()=>{
  const f=fixture();await f.archive.reconcile();
  f.navigate('home');assert.equal(await f.archive.reconcile(),null);
  f.navigate(other);assert.equal(await f.archive.reconcile(),null);
  f.setRows([row('other-message','new')]);await f.archive.reconcile();
  assert.equal(f.saved.length,2);
  assert.equal(f.saved[1].source.conversationId,other);
});

test('enqueue during an in-flight flush is drained without a timer tick',async()=>{
  const f=fixture();await f.archive.reconcile();const first=f.saved[0];
  f.setRows([row(mid,'second')]);await f.archive.reconcile();const second=f.saved[1];
  const storage=new Map(),sent=[];
  let entered,release;
  const started=new Promise(resolve=>{entered=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  const outbox=createOutbox({get:async(k,d)=>storage.get(k)??d,set:async(k,v)=>storage.set(k,v),
    remove:async k=>storage.delete(k),keys:async()=>[...storage.keys()],
    deliver:async body=>{
      const snapshot=JSON.parse(body);sent.push(snapshot);
      if(sent.length===1){entered();await gate;}
      return {ok:true,digest:await semanticDigest(snapshot)};
    }});
  await outbox.enqueue(first);
  const flush=outbox.flush();await started;
  await outbox.enqueue(second);const again=outbox.flush();release();
  await Promise.all([flush,again]);
  assert.equal(sent.length,2);assert.equal(await outbox.count(),0);
});

test('plain, Project and custom GPT conversation URLs share identity; unrelated routes are rejected',async()=>{
  const {conversationId}=await import('../src/capture.mjs');
  for(const path of ['/c/'+cid,'/g/g-p-123456-project/c/'+cid,'/g/g-custom-GPT/c/'+cid])
    assert.equal(conversationId('https://chatgpt.com'+path),cid);
  for(const url of ['https://evil.invalid/c/'+cid,'https://chatgpt.com/share/'+cid,'https://chatgpt.com/g/g-123','https://chatgpt.com/foo/c/'+cid])
    assert.equal(conversationId(url),null);
});
test('empty outbox reports zero acknowledgements; only a real receipt counts',async()=>{
  const f=fixture();await f.archive.reconcile();
  const storage=new Map();
  const outbox=createOutbox({get:async(k,d)=>storage.get(k)??d,set:async(k,v)=>storage.set(k,v),
    remove:async k=>storage.delete(k),keys:async()=>[...storage.keys()],
    deliver:async body=>({ok:true,digest:await semanticDigest(JSON.parse(body))})});
  assert.equal(await outbox.flush(),0);
  await outbox.enqueue(f.saved[0]);
  assert.equal(await outbox.flush(),1);
  assert.equal(await outbox.flush(),0);
});

test('request matching does not depend on URLSearchParams iterator in a wrapped realm',async()=>{
  const {matchRequest}=await import('../../../packages/transcript-core/src/chatgpt.mjs');
  const base='https://chatgpt.com/backend-api/conversations/'+cid;
  const descriptor=Object.getOwnPropertyDescriptor(URL.prototype,'searchParams');
  Object.defineProperty(URL.prototype,'searchParams',{configurable:true,get(){throw new Error('Wrapped URLSearchParams unavailable');}});
  try{
    assert.deepEqual(matchRequest({url:base+'?num_turns=10&include_has_versions=true',method:'GET'}),{conversationId:cid,kind:'initial',cursor:null});
    assert.equal(matchRequest({url:base+'?num_turns=10&num_turns=20',method:'GET'}),null);
    assert.equal(matchRequest({url:base+'?unknown=true',method:'GET'}),null);
    assert.equal(matchRequest({url:base+'?num_turns=%ZZ',method:'GET'}),null);
    assert.equal(matchRequest({url:base+'/messages?before='+mid,method:'GET'}).cursor,mid);
  }finally{Object.defineProperty(URL.prototype,'searchParams',descriptor);}
});
test('validated ordinary response is archived even when the DOM exposes no message attributes',async()=>{
  const f=fixture();f.setRows([]);
  const response={conversation_id:cid,title:'Fixture',current_node:mid,messages:[{id:mid,author:{role:'user'},channel:null,
    recipient:'all',content:{content_type:'text',parts:['network only']},metadata:{}}],
    page_info:{start_cursor:mid,end_cursor:mid,has_previous_page:false,has_next_page:false}};
  const record={url:'https://chatgpt.com/backend-api/conversations/'+cid+'?num_turns=10',method:'GET',status:200,response:JSON.stringify(response)};
  assert.equal(f.archive.receive(record),true);
  await f.archive.reconcile();await f.archive.reconcile();
  assert.equal(f.saved.length,1);
  assert.equal(f.saved[0].capture.method,'observed-network');
  assert.equal(f.saved[0].capture.freshness,'unverified');
  assert.equal(f.saved[0].coverage.activePath,'observed-complete');
  assert.equal(f.saved[0].messages.m0.parts[0].text,'network only');
  f.navigate(other);assert.equal(f.archive.receive(record),false);
  assert.equal(await f.archive.reconcile(),null);
});
test('network assembly rejects a mismatched response identity without DOM evidence',async()=>{
  const f=fixture();f.setRows([]);
  const record={url:'https://chatgpt.com/backend-api/conversations/'+cid,method:'GET',status:200,response:JSON.stringify({
    conversation_id:other,messages:[],page_info:{}})};
  assert.equal(f.archive.receive(record),true);
  assert.equal(await f.archive.reconcile(),null);
  assert.match(f.archive.networkError(),/identity mismatch/);
  assert.equal(f.saved.length,0);
});
