import test from 'node:test';
import assert from 'node:assert/strict';
import {createStreamReducer,readConversationStream} from '../src/stream-acquisition.mjs';
const cid='00000000-0000-4000-8000-000000000009',aid='00000000-0000-4000-8000-000000000001',uid='00000000-0000-4000-8000-000000000002',hid='00000000-0000-4000-8000-000000000003';
const seed=(id,role,channel,text='')=>({id,author:{role},channel,recipient:'all',content:{content_type:'text',parts:[text]},metadata:{},status:'in_progress'});
const initial=(message,c)=>({p:'',o:'add',v:{conversation_id:cid,message},c});
test('stateful delta decoding isolates hidden and indexed messages; only completed visible text survives',()=>{
  const r=createStreamReducer(cid);
  r.accept({conversation_id:cid,type:'resume_conversation_token',token:'never retain'});
  r.accept({type:'input_message',conversation_id:cid,input_message:seed(uid,'user',null,'test')});
  r.accept(initial(seed(hid,'assistant','analysis','private'),1));r.accept({p:'/message/content/parts/0',o:'append',v:'hidden secret'});
  r.accept(initial(seed(aid,'assistant','final',''),2));r.accept({p:'/message/content/parts/0',o:'append',v:'受信'});r.accept({v:'成功'});
  r.accept({c:1,v:'more hidden'});r.accept({c:2,v:'。'});
  assert.deepEqual(r.view().rows.map(r=>r.text),['test','受信成功。']);assert.deepEqual(r.view().completed.map(m=>m.providerId),[uid]);
  r.accept({p:'',o:'patch',v:[{p:'/message/status',o:'replace',v:'finished_successfully'}]});r.accept('[DONE]');
  assert.deepEqual(r.view().completed.map(m=>m.parts[0].text),['test','受信成功。']);assert.ok(!JSON.stringify(r.view()).includes('hidden'));
});
test('mismatched conversation and visibility changes fail closed',()=>{
  const r=createStreamReducer(cid);r.accept(initial(seed(aid,'assistant','final','public'),1));r.accept({p:'/message/channel',o:'replace',v:'analysis'});r.accept({v:'private'});r.accept('[DONE]');assert.equal(r.view().rows.length,0);
  const other=createStreamReducer(cid);other.accept(initial(seed(aid,'assistant','final','public'),1));other.accept({conversation_id:aid});assert.equal(other.view().rows.length,0);
});
test('fragmented UTF-8 SSE produces an incremental frame and completed observation',async()=>{
  const lines=[JSON.stringify(initial(seed(aid,'assistant','final',''),2)),JSON.stringify({p:'/message/content/parts/0',o:'append',v:'日本語'}),JSON.stringify({v:'。'}),JSON.stringify({p:'/message/status',o:'replace',v:'finished_successfully'}),'[DONE]'];
  const bytes=new TextEncoder().encode(lines.map(x=>'event: delta\r\ndata: '+x+'\r\n\r\n').join(''));
  const response=new Response(new ReadableStream({start(controller){for(let i=0;i<bytes.length;i+=7)controller.enqueue(bytes.slice(i,i+7));controller.close();}}));
  const frames=[];await readConversationStream(response,cid,v=>frames.push(v));
  assert.ok(frames.some(v=>!v.ended));assert.equal(frames.at(-1).rows[0].text,'日本語。');assert.ok(frames.some(f=>f.completed.some(m=>m.parts[0].text==='日本語。')));
});
test('EOF without DONE never commits partial content',async()=>{
  const response=new Response('data: '+JSON.stringify(initial(seed(aid,'assistant','final','preview'),2))+'\n\n');
  const frames=[];await readConversationStream(response,cid,v=>frames.push(v));assert.equal(frames.at(-1).interrupted,true);assert.equal(frames.at(-1).completed.length,0);
});

test('explicit completion persists before DONE, including public attachments and commentary',async()=>{
  const m=seed(aid,'assistant','final','complete');
  m.metadata.attachments=[{id:'file-test',name:'a.txt',mime_type:'text/plain',size:3}];
  const response=new Response('data: '+JSON.stringify(initial(m,0))+'\n\ndata: '+JSON.stringify({p:'/message/status',o:'replace',v:'finished_successfully'})+'\n\n');
  const frames=[];await readConversationStream(response,cid,f=>frames.push(f));
  const complete=frames.find(f=>f.completed.some(m=>m.providerId===aid));
  assert.ok(complete&&!complete.ended);
  assert.equal(complete.completed[0].parts[1].kind,'file');
  assert.equal(frames.at(-1).interrupted,true);
});
test('direct message seed, whole parts replacement and harmless identity repetition',()=>{
  const r=createStreamReducer(cid);
  r.accept({conversation_id:cid,v:seed(aid,'assistant','final','')});
  r.accept({p:'/message/channel',o:'replace',v:'final'});
  r.accept({p:'/message/content/parts',o:'replace',v:['complete']});
  r.accept({p:'/message/status',o:'replace',v:'finished_successfully'});
  assert.equal(r.view().completed[0].parts[0].text,'complete');
});
