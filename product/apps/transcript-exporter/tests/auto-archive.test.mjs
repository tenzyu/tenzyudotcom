import test from 'node:test';
import assert from 'node:assert/strict';
import {createAutoArchive} from '../src/auto-archive.mjs';
import {createOutbox} from '../src/archive-outbox.mjs';
import {semanticDigest} from '../../../packages/transcript-core/src/index.mjs';
const cid='00000000-0000-4000-8000-000000000009',other='00000000-0000-4000-8000-000000000008',mid='00000000-0000-4000-8000-000000000001';
const url='https://chatgpt.com/backend-api/conversations/'+cid;
const response=text=>({conversation_id:cid,title:'Fixture',current_node:mid,messages:[{id:mid,author:{role:'user'},channel:null,recipient:'all',content:{content_type:'text',parts:[text]},metadata:{}}],page_info:{start_cursor:mid,end_cursor:mid,has_previous_page:false,has_next_page:false}});
const record=text=>({url,method:'GET',status:200,response:JSON.stringify(response(text))});
function fixture(){
  let page='https://chatgpt.com/c/'+cid,rows=[{id:mid,role:'user'}],saved=[];
  const archive=createAutoArchive({url:()=>page,read:()=>({conversationId:page.split('/').at(-1),rows}),enqueue:async s=>{saved.push(s);return semanticDigest(s);}});
  return {archive,saved,setRows:v=>{rows=v;},navigate:id=>{page='https://chatgpt.com/c/'+id;}};
}
test('only observed responses create snapshots; duplicate responses and DOM-only changes do not',async()=>{
  const f=fixture();assert.equal(await f.archive.reconcile(),null);
  f.archive.receive(record('one'));await f.archive.reconcile();await f.archive.reconcile();
  f.setRows([{id:mid,role:'user',text:'not a response'}]);await f.archive.reconcile();
  f.archive.receive(record('two'));await f.archive.reconcile();
  assert.deepEqual(f.saved.map(s=>s.messages.m0.parts[0].text),['one','two']);
  assert.ok(f.saved.every(s=>s.capture.method==='observed-network'));
});
test('navigation and stale response identities do not contaminate observations',async()=>{
  const f=fixture();f.archive.receive(record('one'));await f.archive.reconcile();f.navigate(other);
  assert.equal(f.archive.receive(record('two')),false);assert.equal(await f.archive.reconcile(),null);assert.equal(f.saved.length,1);
});
test('validated response is archived without DOM attributes',async()=>{
  const f=fixture();f.setRows([]);f.archive.receive(record('one'));await f.archive.reconcile();assert.equal(f.saved.length,1);
});
test('outbox retains failed delivery, removes only acknowledged content and drains concurrent enqueue',async()=>{
  const f=fixture();f.archive.receive(record('one'));await f.archive.reconcile();f.archive.receive(record('two'));await f.archive.reconcile();
  const storage=new Map(),sent=[];
  const options={get:async(k,d)=>storage.get(k)??d,set:async(k,v)=>storage.set(k,v),remove:async k=>storage.delete(k),keys:async()=>[...storage.keys()]};
  const failed=createOutbox({...options,deliver:async()=>{throw Error('offline');}});
  await failed.enqueue(f.saved[0]);await failed.enqueue({...f.saved[0],id:'different'});assert.equal(await failed.count(),1);await assert.rejects(failed.flush(),/offline/);
  let entered,release;const started=new Promise(r=>{entered=r;}),gate=new Promise(r=>{release=r;});
  const restarted=createOutbox({...options,deliver:async body=>{const snapshot=JSON.parse(body);sent.push(snapshot);if(sent.length===1){entered();await gate;}return {ok:true,digest:await semanticDigest(snapshot)};}});
  const flush=restarted.flush();await started;await restarted.enqueue(f.saved[1]);const again=restarted.flush();release();
  await Promise.all([flush,again]);assert.equal(await restarted.count(),0);assert.equal(sent.length,2);
});
test('plain, Project and custom GPT routes share identity',async()=>{
  const {conversationId}=await import('../src/capture.mjs');
  for(const path of ['/c/'+cid,'/g/g-p-123456-project/c/'+cid,'/g/g-custom-GPT/c/'+cid])assert.equal(conversationId('https://chatgpt.com'+path),cid);
  for(const value of ['https://evil.invalid/c/'+cid,'https://chatgpt.com/share/'+cid,'https://chatgpt.com/foo/c/'+cid])assert.equal(conversationId(value),null);
});

test('changed response schema cannot replace an admitted initial epoch',async()=>{
  const f=fixture();
  assert.equal(f.archive.receive(record('valid')),true);await f.archive.reconcile();
  const epoch=f.archive.route().epoch;
  assert.equal(f.archive.receive({...record('invalid'),response:JSON.stringify({conversation_id:cid,new_schema:[]})}),false);
  assert.equal(f.archive.route().epoch,epoch);
  assert.equal(f.archive.status().lastRejection,'schema');
  assert.equal(f.archive.status().accepted,1);assert.equal(f.archive.status().rejected,1);
  await f.archive.reconcile();
  assert.equal(f.saved.length,1);assert.equal(f.archive.snapshot().messages.m0.parts[0].text,'valid');
  assert.equal(f.archive.receive(record('later valid')),true);await f.archive.reconcile();
  assert.equal(f.saved.length,2);assert.equal(f.saved.at(-1).messages.m0.parts[0].text,'later valid');
});

test('full conversation tree is admitted with zero DOM IDs, replaces the page epoch and refuses stale pagination',async()=>{
  const f=fixture();f.setRows([]);f.archive.receive(record('legacy page'));await f.archive.reconcile();
  const treeUrl=url.replace('/conversations/','/conversation/');
  const a='00000000-0000-4000-8000-000000000007';
  const tree={title:'Full tree',conversation_id:cid,current_node:a,mapping:{
    root:{id:'root',parent:null,children:[mid],message:null},
    [mid]:{id:mid,parent:'root',children:[a],message:response('tree prompt').messages[0]},
    [a]:{id:a,parent:mid,children:[],message:{id:a,author:{role:'assistant'},channel:'final',recipient:'all',content:{content_type:'text',parts:['tree answer']},metadata:{}}}
  }};
  const rec=()=>({url:treeUrl,method:'GET',status:200,response:JSON.stringify(tree)});
  assert.equal(f.archive.receive(rec()),true);
  assert.equal(f.archive.cursor(),null);
  const epoch=f.archive.route().epoch;
  assert.equal(f.archive.receive({...record('old history'),url:url+'/messages?before='+mid}),false);
  await f.archive.reconcile();
  assert.equal(f.saved.length,2);assert.equal(f.archive.snapshot().messages.m1.parts[0].text,'tree answer');
  assert.equal(f.archive.receive(rec()),true);await f.archive.reconcile();assert.equal(f.saved.length,2);
  tree.mapping[a].message.status='in_progress';
  assert.equal(f.archive.receive(rec()),false);
  assert.equal(f.archive.status().lastRejection,'generating');
  assert.equal(f.archive.route().epoch,epoch);
  await f.archive.reconcile();assert.equal(f.saved.length,2);
  tree.mapping[a].message.status='finished_successfully';tree.mapping[a].message.content.parts=['updated answer'];
  assert.equal(f.archive.receive(rec()),true);await f.archive.reconcile();
  assert.equal(f.saved.length,3);assert.equal(f.archive.snapshot().messages.m1.parts[0].text,'updated answer');
});
