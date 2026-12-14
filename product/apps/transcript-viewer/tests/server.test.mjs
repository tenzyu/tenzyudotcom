import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {request} from 'node:http';
import {writeObservation} from '../../../packages/transcript-storage/src/index.mjs';
import {startViewer} from '../src/server.mjs';
const snapshot=(id,conversationId,title)=>({schemaVersion:1,id,source:{provider:'test',conversationId},title,createdAt:null,updatedAt:null,exportedAt:'2026-01-01T00:00:00.000Z',capture:{method:'visible-dom',freshness:'unverified',rawRecordCount:1},coverage:{activePath:'partial',revisions:'not-loaded',assets:'unavailable'},messages:{m0:{providerId:'1',role:'user',createdAt:null,parentProviderId:null,hasVersions:false,parts:[{kind:'markdown',text:'日本語 <script>unsafe</script>',language:null,availability:'inline'}]}},activePath:['m0'],revisions:[]});
test('real loopback HTTP, on-demand load, directory updates and origin/host/path guards',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'transcript-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const first=await writeObservation(dir,snapshot('1','a','first'));
  const server=await startViewer(dir);
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  assert.equal(server.address().address,'127.0.0.1');
  const base='http://127.0.0.1:'+server.address().port;
  const page=await fetch(base);
  assert.equal(page.status,200);assert.ok(page.headers.get('content-security-policy').includes("default-src 'none'"));
  const shared=await fetch(base+'/design-system.css');
  assert.equal(shared.status,200);
  const stylesheet=await shared.text();assert.ok(stylesheet.includes('--primary')&&stylesheet.includes('--muted-foreground'));
  const font=stylesheet.match(/assets\/[A-Za-z0-9_.-]+\.woff2/)?.[0];
  assert.ok(font,'shared stylesheet has a local font asset');
  const fontResponse=await fetch(base+'/'+font);assert.equal(fontResponse.status,200);assert.equal(fontResponse.headers.get('content-type'),'font/woff2');
  assert.equal((await fetch(base+'/assets/unknown.woff2')).status,404);
  const list=()=>fetch(base+'/api/list').then(r=>r.json());
  const org={method:'POST',headers:{origin:base,'x-transcript-operation':'1','content-type':'application/json'},body:JSON.stringify({kind:'labels',source:{provider:'test',conversationId:'a'},group:'Engineering',tags:['viewer']})};
  assert.equal((await fetch(base+'/api/organization',{...org,headers:{...org.headers,origin:'https://evil.invalid'}})).status,403);
  assert.equal((await fetch(base+'/api/organization',org)).status,200);
  assert.equal((await (await fetch(base+'/api/organization')).json()).labels[0].group,'Engineering');
  assert.equal((await list()).groups.length,1);
  const response=await fetch(base+'/api/archive?id='+first.digest);
  assert.equal((await response.json()).title,'first');
  const exact=JSON.stringify(snapshot('3','c','Imported formatting'),null,2)+'\n';
  const {semanticDigest}=await import('../../../packages/transcript-core/src/index.mjs');
  const digest=await semanticDigest(JSON.parse(exact));
  await writeObservation(dir,JSON.parse(exact),{originalBytes:Buffer.from(exact)});
  assert.equal(await (await fetch(base+'/api/archive?id='+digest)).text(),exact);
  assert.equal((await fetch(base+'/api/snapshot?id='+first.digest)).status,404);
  const merged=await (await fetch(base+'/api/conversation?provider=test&id=a')).json();
  assert.equal(merged.entities[0].message.parts[0].text,'日本語 <script>unsafe</script>');
  const tool=snapshot('7','tool','Lazy tool');tool.messages.m0.parts=[{kind:'tool-result',text:JSON.stringify({tool:'fixture',text:'very large payload',omitted:false}),language:null,availability:'inline'}];
  const savedTool=await writeObservation(dir,tool);
  const preview=await (await fetch(base+'/api/conversation?provider=test&id=tool')).json();
  assert.equal(preview.entities[0].message.parts[0].lazy,true);
  assert.ok(!JSON.stringify(preview).includes('very large payload'));
  assert.deepEqual(await (await fetch(base+'/api/message?id='+savedTool.digest+'&message=m0')).json(),tool.messages.m0);
  assert.ok((await (await fetch(base+'/api/message-search?q=very%20large')).json()).includes(preview.entities[0].key));
  const update=snapshot('5','a','Updated');
  update.exportedAt='2026-02-01T00:00:00Z';
  update.messages.m0.parts[0].text='new text';
  await writeObservation(dir,update);
  const refreshed=await (await fetch(base+'/api/conversation?provider=test&id=a')).json();
  assert.equal(refreshed.title,'Updated');
  assert.equal(refreshed.paths.length,2);
  assert.equal(refreshed.entities.find(e=>e.id===refreshed.active[0]).message.parts[0].text,'new text');
  const attached=snapshot('4','d','File');
  attached.messages.m0.parts.push({kind:'file',language:null,availability:'reference-only',text:JSON.stringify({id:'file-test',name:'sample.bin',size:3,mime:'application/octet-stream'})});
  const record=await writeObservation(dir,attached);
  const url=base+'/api/attachment?id='+record.digest+'&message=m0&part=1';
  assert.equal((await fetch(url)).status,404);
  const upload={method:'POST',headers:{origin:base,'x-transcript-attachment':'1','content-type':'application/octet-stream'},body:Buffer.from([0,255,1])};
  assert.equal((await fetch(url,{...upload,headers:{...upload.headers,origin:'https://evil.invalid'}})).status,403);
  assert.equal((await fetch(url,{...upload,body:Buffer.from([1])})).status,400);
  assert.equal((await fetch(url,upload)).status,200);
  assert.equal((await fetch(url,{...upload,body:Buffer.from([0,255,2])})).status,409);
  const downloaded=await fetch(url);
  assert.equal(downloaded.headers.get('content-disposition'),'attachment');
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),Buffer.from([0,255,1]));
  assert.equal((await fetch(base+'/api/attachment?id='+record.digest+'&message=..%2Fsecret&part=1')).status,404);
  await writeObservation(dir,snapshot('2','b','new'));
  assert.equal((await list()).groups.length,5);
  assert.equal((await fetch(base+'/api/archive?id=..%2Fetc%2Fpasswd')).status,404);
  assert.equal((await fetch(base+'/api/list',{headers:{origin:'https://example.invalid'}})).status,403);
  const hostStatus=await new Promise((resolve,reject)=>{
    const req=request(base+'/api/list',{headers:{host:'evil.invalid'}},res=>{res.resume();resolve(res.statusCode);});req.on('error',reject);req.end();
  });
  assert.equal(hostStatus,403);
});

test('SSE sends live frames and new archive generations without rescanning JSON',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'transcript-events-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const server=await startViewer(dir),controller=new AbortController();
  t.after(()=>{controller.abort();server.closeAllConnections();return new Promise(r=>server.close(r));});
  const base='http://127.0.0.1:'+server.address().port;
  const response=await fetch(base+'/api/events',{signal:controller.signal});
  assert.equal(response.status,200);const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
  async function next(){for(;;){const end=buffer.indexOf('\n\n');if(end>=0){const event=buffer.slice(0,end);buffer=buffer.slice(end+2);if(event.startsWith('data: '))return JSON.parse(event.slice(6));continue;}const {value,done}=await reader.read();if(done)throw Error('Event stream closed');buffer+=decoder.decode(value,{stream:true});}}
  const first=await next();assert.equal(first.frames.length,0);
  const {putLiveFrame}=await import('../../../packages/transcript-storage/src/live.mjs');
  await putLiveFrame(dir,{session:'00000000-0000-4000-8000-000000000001',conversationId:'00000000-0000-4000-8000-000000000009',sequence:1,title:'Live',generating:true,rows:[{id:'00000000-0000-4000-8000-000000000002',role:'assistant',text:'live text'}]});
  const live=await next();assert.equal(live.frames[0].rows[0].text,'live text');assert.equal(live.generation,first.generation);
  await writeObservation(dir,snapshot('1','a','Saved'));const saved=await next();assert.notEqual(saved.generation,first.generation);
  controller.abort();
});

test('merged HTTP projection recovers older ancestry across branch switches and incremental appends',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'transcript-ancestry-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  function observation(id,ids,day,coverage='partial'){
    const s=snapshot(id,'ancestry','Ancestry');
    s.exportedAt='2026-01-'+String(day).padStart(2,'0')+'T00:00:00Z';
    s.capture.method='observed-network';s.capture.rawRecordCount=ids.length;
    s.coverage.activePath=coverage;
    s.messages=Object.fromEntries(ids.map((providerId,i)=>['m'+i,{...s.messages.m0,providerId,parts:[{...s.messages.m0.parts[0],text:providerId}]}]));
    s.activePath=Object.keys(s.messages);return s;
  }
  const initial=observation('a',['root','a','b','old-branch'],1,'observed-complete');
  const first=await writeObservation(dir,initial);
  const server=await startViewer(dir);
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  async function active(){
    const response=await fetch(base+'/api/conversation?provider=test&id=ancestry');assert.equal(response.status,200);
    const m=await response.json();return m.active.map(id=>m.entities.find(e=>e.id===id).message.providerId);
  }
  assert.deepEqual(await active(),['root','a','b','old-branch']);
  await writeObservation(dir,observation('b',['b','new-branch'],2));
  assert.deepEqual(await active(),['root','a','b','new-branch']);
  await writeObservation(dir,observation('c',['disconnected'],3));
  assert.deepEqual(await active(),['disconnected']);
  const latest=observation('d',['new-branch','tail'],4);
  const last=await writeObservation(dir,latest);
  assert.deepEqual(await active(),['root','a','b','new-branch','tail']);
  assert.deepEqual(await (await fetch(base+'/api/archive?id='+first.digest)).json(),initial);
  assert.deepEqual(await (await fetch(base+'/api/archive?id='+last.digest)).json(),latest);
});

test('merged JSON download uses the durable active path and full content-addressed payloads',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'transcript-merged-export-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  function observation(id,ids,day,coverage='partial'){
    const s=snapshot(id,'export','Merged export');
    s.exportedAt='2026-01-'+String(day).padStart(2,'0')+'T00:00:00Z';
    s.capture.method='observed-network';s.capture.rawRecordCount=ids.length;s.coverage.activePath=coverage;
    s.messages=Object.fromEntries(ids.map((providerId,i)=>['m'+i,{...s.messages.m0,providerId,parts:[{...s.messages.m0.parts[0],text:providerId}]}]));
    s.activePath=Object.keys(s.messages);return s;
  }
  const first=observation('a',['root','tool','anchor','old'],1,'observed-complete');
  first.messages.m1.role='tool';
  first.messages.m1.parts[0].kind='tool-result';
  first.messages.m1.parts[0].text=JSON.stringify({tool:'fixture',text:'payload 日本語\n'+ 'long result '.repeat(1024),omitted:false});
  const saved=await writeObservation(dir,first);
  const server=await startViewer(dir);
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const query='?provider=test&id=export';
  const preview=()=>fetch(base+'/api/conversation'+query).then(r=>r.json());
  assert.equal((await preview()).historyCoverage.activePath,'observed-complete');
  const latest=observation('b',['anchor','tail'],2);
  latest.messages.m0.parts[0].text='updated anchor';
  await writeObservation(dir,latest);
  const view=await preview();
  const response=await fetch(base+'/api/conversation/export'+query);
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-disposition'),/^attachment;/);
  const result=await response.json();
  assert.equal(result.format,'merged-conversation');
  assert.equal(result.coverage.activePath,'partial');
  assert.equal(view.historyCoverage.activePath,result.coverage.activePath);
  assert.deepEqual(result.activePath.map(id=>result.messages[id].providerId),['root','tool','anchor','tail']);
  assert.deepEqual(result.activePath.map(id=>result.messages[id].providerId),view.active.map(id=>view.entities.find(e=>e.id===id).message.providerId));
  assert.deepEqual(result.messages.m1,first.messages.m1);
  assert.equal(result.messages.m2.parts[0].text,'updated anchor');
  assert.deepEqual(result.provenance.m1,{digest:saved.digest,messageId:'m1'});
  assert.equal((await fetch(base+'/api/conversation/export?provider=test&id=missing')).status,404);
  assert.equal((await fetch(base+'/api/conversation/export'+query,{headers:{origin:'https://evil.invalid'}})).status,403);
  assert.equal(await (await fetch(base+'/api/archive?id='+saved.digest)).text(),JSON.stringify(first));
  // Repeated export after a cached preview remains current, including stream suffixes.
  const stream=observation('c',['tail','stream'],3);stream.capture.method='observed-stream';
  await writeObservation(dir,stream);
  const next=await (await fetch(base+'/api/conversation/export'+query)).json();
  assert.deepEqual(next.activePath.map(id=>next.messages[id].providerId),['root','tool','anchor','tail','stream']);
});

test('durable rendered recovery survives a live lease and reconciles after provider messages arrive',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'transcript-rendered-recovery-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const id='00000000-0000-4000-8000-000000000009';
  const {putLiveFrame,LIVE_TTL}=await import('../../../packages/transcript-storage/src/live.mjs');
  const now=Date.now()-LIVE_TTL-1000;
  const prompt1='What next?',prompt2='Proceed';
  const text=[prompt1,'First answer',prompt2,'Second answer'].join('\n\n');
  await putLiveFrame(dir,{session:'00000000-0000-4000-8000-000000000001',conversationId:id,sequence:1,title:'Rendered only',source:'waiting',generating:false,rows:[],renderedTail:{text,truncated:false}},now);
  const server=await startViewer(dir);t.after(()=>new Promise(r=>server.close(r)));
  const base='http://127.0.0.1:'+server.address().port,q='?provider=chatgpt&id='+id;
  const get=async url=>{const response=await fetch(base+url);assert.equal(response.status,200);return response.json();};
  assert.deepEqual((await get('/api/list')).renderedConversations.map(r=>r.conversationId),[id]);
  const raw=await get('/api/conversation/export'+q);
  assert.deepEqual(raw.messages,{});
  assert.equal(raw.renderedEvidence.observations[0].text,text);
  assert.equal(raw.renderedEvidence.completeness.status,'unknown');
  const s=snapshot('observed',id,'Canonical');
  s.source.provider='chatgpt';s.capture.method='observed-stream';s.capture.rawRecordCount=2;
  s.messages.m0.parts[0].text=prompt1;
  s.messages.m1={...structuredClone(s.messages.m0),providerId:'2'};
  s.messages.m1.parts[0].text=prompt2;s.activePath=['m0','m1'];
  await writeObservation(dir,s);
  assert.deepEqual((await get('/api/list')).renderedConversations,[]);
  const recovered=await get('/api/rendered-recovery?id='+id);
  assert.deepEqual(recovered.excerpts.map(r=>r.text),['First answer','Second answer']);
  const merged=await get('/api/conversation/export'+q);
  assert.deepEqual(merged.renderedEvidence.excerpts,recovered.excerpts);
  assert.equal(merged.capture.messageCount,2);
  assert.deepEqual(merged.renderedEvidence.completeness,recovered.completeness);
  assert.equal(recovered.completeness.turns.textOnlyRecovered,2);
  // A later rich capture may project different text (UI/layout changes).
  // It must not erase the previously readable two-turn recovery.
  const {renderedSurfaceText}=await import('../../../packages/transcript-core/src/rendered-surface.mjs');
  const n=(tag,children)=>[tag,{},children];
  const presentation={version:1,node:n('div',[n('p',[prompt1]),n('h2',['First answer (recaptured)']),n('p',[prompt2]),n('table',[n('tbody',[n('tr',[n('td',['Second answer']),n('td',['42'])])])])])};
  await putLiveFrame(dir,{session:'00000000-0000-4000-8000-000000000002',conversationId:id,sequence:1,title:'Rendered only',source:'waiting',generating:false,rows:[],renderedTail:{text:renderedSurfaceText(presentation),presentation,truncated:false}},now+1);
  const recaptured=await get('/api/rendered-recovery?id='+id);
  assert.equal(recaptured.excerpts.length,2);
  assert.ok(recaptured.excerpts.every(r=>r.presentation&&r.variantCount===2&&r.alternatives.length===1));
  assert.equal(recaptured.latest.format,'presentation-v1');
  assert.equal(recaptured.completeness.turns.structuredRecovered,2);
  assert.equal(recaptured.completeness.turns.multipleVersions,2);
  assert.deepEqual((await get('/api/conversation/export'+q)).renderedEvidence.excerpts,recaptured.excerpts);
  const complete=structuredClone(s);
  complete.id='complete';complete.exportedAt='2026-02-01T00:00:00Z';complete.capture.method='observed-network';
  complete.messages.m2={...structuredClone(s.messages.m0),role:'assistant',providerId:'3'};complete.messages.m2.parts[0].text='First answer';
  complete.messages.m3={...structuredClone(s.messages.m0),role:'assistant',providerId:'4'};complete.messages.m3.parts[0].text='Second answer';complete.activePath=['m0','m2','m1','m3'];complete.capture.rawRecordCount=4;
  await writeObservation(dir,complete);
  const repaired=await get('/api/rendered-recovery?id='+id);
  assert.deepEqual(repaired.excerpts,[]);assert.equal(repaired.completeness.turns.providerBacked,2);
  assert.equal(repaired.completeness.freshness,'unverified');
  assert.equal((await get('/api/rendered-observations?id='+id))[0].text,text);
});

test('singular native tree reaches the durable Viewer and merged export without DOM message IDs',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'transcript-native-tree-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const {createAutoArchive}=await import('../../transcript-exporter/src/auto-archive.mjs');
  const {startReceiver}=await import('../../transcript-exporter/native/receiver.mjs');
  const token='a'.repeat(64),receiver=await startReceiver({directory:dir,token,port:0});
  t.after(()=>new Promise(resolve=>receiver.close(resolve)));
  const endpoint='http://127.0.0.1:'+receiver.address().port+'/v1/snapshots';
  const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
  const id=uuid(9),u=uuid(1),a=uuid(2),other=uuid(3);
  const msg=(id,role,text)=>({id,author:{role},recipient:'all',channel:role==='user'?null:'final',
    content:{content_type:'text',parts:[text]},metadata:{}});
  const n=(id,parent,children,message=null)=>({id,parent,children,message});
  const answer='## Native answer\n\n| Metric | Value |\n|---|---|\n| Good | 42 |';
  const raw={conversation_id:id,current_node:a,title:'Tree fixture',mapping:{
    root:n('root',null,[u]),[u]:n(u,'root',[a,other],msg(u,'user','Question')),
    [a]:n(a,u,[],msg(a,'assistant',answer)),[other]:n(other,u,[],msg(other,'assistant','Alternative branch'))
  }};
  const archive=createAutoArchive({url:()=> 'https://chatgpt.com/c/'+id,
    read:()=>({conversationId:id,rows:[]}),
    enqueue:async snapshot=>{
      const response=await fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(snapshot)});
      assert.equal(response.status,200);
      return (await response.json()).digest;
    }});
  assert.equal(archive.receive({url:'https://chatgpt.com/backend-api/conversation/'+id,method:'GET',status:200,response:JSON.stringify(raw)}),true);
  const receipt=await archive.reconcile();
  assert.equal(receipt.coverage,'observed-complete');assert.equal(archive.cursor(),null);
  const server=await startViewer(dir);t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port,q='?provider=chatgpt&id='+id;
  const get=async path=>{const response=await fetch(base+path);assert.equal(response.status,200);return response.json();};
  const view=await get('/api/conversation'+q),merged=await get('/api/conversation/export'+q);
  assert.deepEqual(merged.activePath.map(k=>merged.messages[k].providerId),[u,a]);
  assert.equal(merged.messages[merged.activePath.at(-1)].parts[0].text,answer);
  assert.equal(merged.renderedEvidence.completeness.turns.providerBacked,1);
  assert.equal(merged.renderedEvidence.completeness.status,'observed-path');
  assert.equal(merged.renderedEvidence.completeness.freshness,'unverified');
  assert.equal(view.paths.length,2);
  assert.ok(view.entities.some(e=>e.message.providerId===other));
  assert.ok(!JSON.stringify(merged.messages).includes('Alternative branch'));
  const original=await get('/api/archive?id='+receipt.digest);
  assert.equal(original.messages[original.revisions[0].paths[0][0]].providerId,other);
});
