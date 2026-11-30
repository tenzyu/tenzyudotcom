import test from 'node:test';
import assert from 'node:assert/strict';
import {createSession,visibleSnapshot} from '../src/capture.mjs';
import {snapshotHtml} from '../src/html.mjs';
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const id=uuid(9),messageId=uuid(1);
const route='https://chatgpt.com/backend-api/conversations/'+id;
const metadata={id:'snapshot',exportedAt:'2026-01-01T00:00:00Z'};
const response={conversation_id:id,title:'Fixture',current_node:messageId,create_time:1,update_time:2,
  messages:[{id:messageId,author:{role:'user'},channel:null,recipient:'all',content:{content_type:'text',parts:['日本語']},metadata:{}}],
  page_info:{start_cursor:messageId,end_cursor:messageId,has_previous_page:false,has_next_page:false}};
function setup(){
  const session=createSession({tabId:7,id,epoch:'test'}),writes=[];
  const filter={write:data=>writes.push(Buffer.from(data)),close(){},disconnect(){this.disconnected=true;}};
  const details={requestId:'a',tabId:7,frameId:0,url:route,method:'GET',originUrl:'https://chatgpt.com/c/'+id};
  return {session,writes,filter,details};
}
test('byte-identical forwarding, scoped observation and visible-tail check',()=>{
  const {session,writes,filter,details}=setup();
  assert.equal(session.tap({...details,tabId:8},()=>{throw Error('unrelated');}),false);
  assert.equal(session.tap({...details,frameId:1},()=>{throw Error('unrelated');}),false);
  assert.equal(session.tap({...details,originUrl:'https://example.invalid/'},()=>{throw Error('unrelated');}),false);
  assert.equal(session.tap(details,()=>filter),true);
  session.status('a',200);
  const bytes=Buffer.from(JSON.stringify(response));
  for(const b of bytes)filter.ondata({data:Uint8Array.of(b).buffer});
  filter.onstop();
  assert.deepEqual(Buffer.concat(writes),bytes);
  assert.equal(session.snapshot([{id:messageId}],metadata).messages.m0.parts[0].text,'日本語');
  assert.throws(()=>session.snapshot([{id:'different'}],metadata),/differs/);
  session.stop();
  assert.equal(session.summary().captures,0);
  assert.equal(session.tap(details,()=>filter),false);
});
test('errors, limits, incomplete and rejected responses cannot report successful capture',()=>{
  const h=setup();h.session.tap(h.details,()=>h.filter);
  assert.throws(()=>h.session.snapshot([{id:messageId}],metadata),/not ready/);
  h.filter.ondata({data:new ArrayBuffer(20*1024*1024+1)});
  assert.equal(h.filter.disconnected,true);assert.equal(h.session.summary().omitted,1);
  assert.equal(h.writes[0].length,20*1024*1024+1);
  const x=setup();x.session.tap(x.details,()=>x.filter);x.session.status('a',500);
  assert.equal(x.filter.disconnected,true);assert.equal(x.session.summary().omitted,1);
});
test('partial canonical projection never interprets archive HTML',()=>{
  const snapshot=visibleSnapshot({...metadata,conversationId:id,title:'<script>',rows:[{id:messageId,role:'assistant',parts:[{kind:'markdown',text:'<img src=x onerror=alert(1)> 日本語',language:null,availability:'inline'}]}]});
  assert.equal(snapshot.coverage.activePath,'partial');assert.equal(snapshot.messages.m0.createdAt,null);
  const html=snapshotHtml(snapshot);assert.ok(html.includes('&lt;img'));assert.ok(!html.includes('<img'));assert.ok(!html.includes('<script>'));
});

test('late HTTP status joins completed response without discarding bytes',()=>{
  const h=setup();h.session.tap(h.details,()=>h.filter);
  const bytes=Buffer.from(JSON.stringify(response));
  h.filter.ondata({data:Uint8Array.from(bytes).buffer});h.filter.onstop();
  assert.equal(h.session.summary().inflight,1);
  assert.equal(h.session.summary().captures,0);
  h.session.status('a',200);
  assert.equal(h.session.summary().inflight,0);
  assert.equal(h.session.summary().captures,1);
  assert.deepEqual(Buffer.concat(h.writes),bytes);
  assert.equal(h.session.snapshot([{id:messageId}],metadata).messages.m0.parts[0].text,'日本語');
});

test('history cursor follows real observed page boundaries',()=>{
  const h=setup(),older=uuid(2);
  assert.equal(h.session.historyCursor(),undefined);
  function observe(details,body){
    const filter={write(){},close(){},disconnect(){}};
    assert.equal(h.session.tap(details,()=>filter),true);
    h.session.status(details.requestId,200);
    filter.ondata({data:Uint8Array.from(Buffer.from(JSON.stringify(body))).buffer});
    filter.onstop();
  }
  observe(h.details,{...response,page_info:{...response.page_info,has_previous_page:true}});
  assert.equal(h.session.historyCursor(),messageId);
  observe({...h.details,requestId:'b',url:route+'/messages?before='+messageId},{
    conversation_id:id,messages:[{...response.messages[0],id:older}],
    page_info:{start_cursor:older,end_cursor:older,has_previous_page:false,has_next_page:true}});
  assert.equal(h.session.historyCursor(),null);
  const snap=h.session.snapshot([{id:messageId}],metadata);
  assert.equal(snap.coverage.activePath,'observed-complete');
  assert.deepEqual(snap.activePath.map(key=>snap.messages[key].providerId),[older,messageId]);
});
