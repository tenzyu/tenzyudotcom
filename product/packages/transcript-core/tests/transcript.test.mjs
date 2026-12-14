import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSnapshot,semanticDigest} from '../src/index.mjs';
import {assembleChatGPT,matchRequest} from '../src/chatgpt.mjs';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const conversationId=id(9000),base='https://chatgpt.com/backend-api/conversations/'+conversationId;
const msg=(n,role='assistant',text='text',extra={})=>({id:id(n),author:{role},channel:role==='assistant'?'final':null,
  recipient:'all',create_time:n,content:{content_type:'text',parts:[text]},metadata:{},...extra});
const payload=(messages,previous=false,history=false)=>({...(!history?{conversation_id:conversationId,title:'日本語',
  current_node:messages.at(-1).id,create_time:1,update_time:2}:{}),messages,
  page_info:{start_cursor:messages[0].id,end_cursor:messages.at(-1).id,has_previous_page:previous,has_next_page:history}});
const capture=(response,url=base)=>({url,method:'GET',status:200,tabId:1,epoch:'e',response});
const run=(captures,extra={})=>assembleChatGPT({conversationId,tabId:1,epoch:'e',captures,id:'snap',exportedAt:'2026-01-01T00:00:00.000Z',...extra});
const visible=s=>s.activePath.map(k=>s.messages[k]);
test('strict request allowlist',()=>{
  assert.equal(matchRequest(capture(null)).kind,'initial');
  for(const url of [base+'?x=1',base+'?num_turns=1&num_turns=2',base+'/messages',base.replace('https:','http:'),base.replace('chatgpt.com','chatgpt.com.example'),base+'#x'])
    assert.equal(matchRequest(capture(null,url)),null);
  assert.equal(matchRequest({...capture(null),method:'POST'}),null);
});
test('round trip, unknown timestamp and hidden record exclusion',()=>{
  const raw=payload([msg(1,'user','日本語',{create_time:null}),msg(2,'system','PRIVATE'),
    msg(3,'assistant','PRIVATE',{channel:null,content:{content_type:'thoughts',parts:['PRIVATE']}}),msg(4,'assistant','answer'),
    msg(5,'user','PRIVATE',{metadata:{is_visually_hidden_from_conversation:true}})]);
  raw.owner='PRIVATE';raw.messages[3].metadata.internal='PRIVATE';
  const s=run([capture(raw)]);
  assert.deepEqual(parseSnapshot(JSON.stringify(s)),s);
  assert.equal(visible(s)[0].createdAt,null);
  assert.deepEqual(visible(s).map(m=>m.parts[0].text),['日本語','answer']);
  assert.ok(!JSON.stringify(s).includes('PRIVATE'));
  assert.equal(s.capture.rawRecordCount,5);
  assert.throws(()=>parseSnapshot(JSON.stringify({...s,schemaVersion:2})),/schemaVersion/);
  assert.throws(()=>parseSnapshot(JSON.stringify({...s,private:'leak'})),/root/);
  assert.throws(()=>parseSnapshot(JSON.stringify({...s,activePath:['m999']})),/path reference/);
});
test('1,481 records, seven inversions, page order and partial coverage',()=>{
  const old=Array.from({length:380},(_,i)=>msg(i+1,'user'));
  const recent=Array.from({length:1101},(_,i)=>msg(i+381));
  for(const i of [10,20,30,40,50,60,70])recent[i].create_time=1;
  const s=run([capture(payload(old,false,true),base+'/messages?before='+recent[0].id),capture(payload(recent,true))]);
  assert.equal(s.capture.rawRecordCount,1481);
  assert.deepEqual(visible(s).map(m=>m.providerId),[...old,...recent].map(m=>m.id));
  assert.equal(s.coverage.activePath,'observed-complete');
  assert.equal(run([capture(payload(recent,true))]).coverage.activePath,'partial');
  assert.equal(s.capture.freshness,'unverified');
});
test('equivalent duplicates, content conflicts and semantic digest',async()=>{
  const p=payload([msg(1)]);
  const a=run([capture(p),capture({...p,safe_urls:['irrelevant']})]);
  const b=run([capture(p)],{id:'other',exportedAt:'2026-01-02T00:00:00.000Z'});
  assert.equal(await semanticDigest(a),await semanticDigest(b));
  assert.throws(()=>run([capture(p),capture(payload([msg(1,'assistant','different')]))]),/Conflicting capture/);
});
test('malformed, scope, identity, disconnected and overlapping pages',()=>{
  const p=payload([msg(2)],true);
  for(const c of [{...capture(p),epoch:'wrong'},{...capture(p),tabId:2},{...capture(p),status:500},capture({...p,conversation_id:id(9999)}),capture('{')])assert.throws(()=>run([c]));
  assert.throws(()=>run([capture(p),capture(payload([msg(1)],false,true),base+'/messages?before='+id(3))]),/Disconnected/);
  assert.throws(()=>run([capture(payload([msg(2),msg(3)],true)),capture(payload([msg(1),msg(3)],false,true),base+'/messages?before='+id(2))]),/Overlapping/);
});
test('separate revisions and conflicting provider ID contents',()=>{
  const initial=capture(payload([msg(1,'user','current',{metadata:{has_versions:true}}),msg(2)]));
  assert.equal(run([initial]).revisions[0].coverage,'not-loaded');
  const s=run([initial,capture([[msg(1,'user','old'),msg(3)],[msg(4,'user','older')]],base+'/versions?message_id='+id(1))]);
  assert.equal(s.revisions[0].paths.length,2);
  assert.equal(s.coverage.revisions,'partial');
  assert.equal(visible(s)[0].parts[0].text,'current');
  assert.equal(s.messages[s.revisions[0].paths[0][0]].parts[0].text,'old');
  assert.notEqual(s.activePath[0],s.revisions[0].paths[0][0]);
  assert.throws(()=>run([initial,capture([[msg(4)]],base+'/versions?message_id='+id(8))]),/Unattributed/);
});
test('widgets and unavailable assets never retain opaque data',()=>{
  const m=msg(1,'assistant','Markdown **bold** and $x^2$',{metadata:{attachments:[{secret:'PRIVATE'}],content_references:[
    {type:'client_defined_widget',category:'writing_block',data:{content:'draft'}},
    {type:'client_defined_widget',category:'code_block',data:{content:'let x=1;',language:'js'}},
    {type:'client_defined_widget',category:'visualization',data:{secret:'PRIVATE'}}]}});
  const s=run([capture(payload([m]))]);
  assert.deepEqual(visible(s)[0].parts.map(p=>p.kind),['markdown','file','writing-block','code','unsupported']);
  assert.ok(!JSON.stringify(s).includes('PRIVATE'));
  assert.equal(s.coverage.assets,'unavailable');
});

test('observed tool activity and attachment metadata retain content without private records',()=>{
  const s=run([capture(payload([
    msg(1,'user','question',{metadata:{attachments:[{id:'file-test',name:'report.txt',mime_type:'text/plain',size:12,private:'PRIVATE'}]}}),
    msg(2,'assistant','',{channel:null,recipient:'example.search',content:{content_type:'code',language:'json',text:'{"query":"example"}'}}),
    msg(3,'tool','',{channel:'commentary',author:{role:'tool',name:'example.search'},content:{content_type:'execution_output',text:'result'}}),
    msg(4,'assistant','PRIVATE',{channel:null,content:{content_type:'thoughts',thoughts:['PRIVATE']}}),
    msg(5,'assistant','progress',{channel:'commentary'}),
    msg(6,'assistant','PRIVATE',{channel:'analysis',recipient:'example.private',content:{content_type:'code',text:'PRIVATE'}}),
    msg(7,'assistant','answer')
  ]))]);
  assert.deepEqual(visible(s).map(m=>m.parts[0].kind),['markdown','tool-call','tool-result','commentary','markdown']);
  assert.equal(JSON.parse(visible(s)[0].parts[1].text).name,'report.txt');
  assert.equal(JSON.parse(visible(s)[1].parts[0].text).text,'{"query":"example"}');
  assert.equal(JSON.parse(visible(s)[2].parts[0].text).text,'result');
  assert.ok(!JSON.stringify(s).includes('PRIVATE'));
  assert.deepEqual(parseSnapshot(JSON.stringify(s)),s);
});
