import test from 'node:test';
import assert from 'node:assert/strict';
import {createConversationProjection,ProjectionLimit} from '../src/conversation.mjs';
import {mergedPathCoverage,serializeMergedExport} from '../src/merged-export.mjs';
const source={provider:'chatgpt',conversationId:'fixture'};
const observations=[],payloads=new Map(),projection=createConversationProjection();
function append(digest,ids,coverage){
  const exportedAt='2026-01-0'+(observations.length+1)+'T00:00:00Z';
  const messages={},keys={};
  for(const [i,id] of ids.entries()){
    const local='m'+i,key=digest+':'+id,tool=id==='tool';
    const message={providerId:id,role:tool?'tool':'user',createdAt:null,parentProviderId:null,hasVersions:false,parts:[{kind:tool?'tool-result':'markdown',text:tool?JSON.stringify({tool:'fixture',text:'complete payload 日本語',omitted:false}):id,language:null,availability:'inline'}]};
    payloads.set(key,Buffer.from(JSON.stringify(message)));keys[local]=key;
    messages[local]=tool?{...message,parts:[{...message.parts[0],text:'preview',lazy:true}]}:message;
  }
  const snapshot={source,title:'Fixture',createdAt:exportedAt,updatedAt:exportedAt,exportedAt,capture:{method:'observed-network'},coverage:{activePath:coverage},messages,activePath:Object.keys(messages),revisions:[]};
  observations.push({...snapshot,digest});projection.append({snapshot,digest,keys});
}
append('a',['root','tool','anchor','old'],'observed-complete');
append('b',['anchor','tail'],'partial');
const model=projection.value();
async function* read(keys){for(const key of keys)yield payloads.get(key);}
test('merged export retains the selected ancestry and original full payloads, not previews or other branches',async()=>{
  const result=JSON.parse(await serializeMergedExport(model,observations,read));
  assert.equal(result.format,'merged-conversation');
  assert.equal(result.capture.method,'derived-merge');
  assert.equal(result.capture.observationCount,2);
  assert.deepEqual(result.activePath,['m0','m1','m2','m3']);
  assert.deepEqual(result.activePath.map(id=>result.messages[id].providerId),['root','tool','anchor','tail']);
  assert.equal(result.messages.m1.parts[0].text,JSON.parse(payloads.get('a:tool')).parts[0].text);
  assert.equal(result.messages.m1.parts[0].lazy,undefined);
  assert.deepEqual(result.provenance.m0,{digest:'a',messageId:'m0'});
  assert.deepEqual(result.provenance.m2,{digest:'b',messageId:'m0'});
  assert.equal(result.coverage.activePath,'partial');
  assert.equal(result.coverage.revisions,'excluded');
  assert.equal(result.createdAt,'2026-01-01T00:00:00Z');
  assert.equal(result.updatedAt,'2026-01-02T00:00:00Z');
});
test('complete coverage requires exact active path evidence, not just an older complete observation',()=>{
  assert.equal(mergedPathCoverage(model,observations),'partial');
  const p=model.paths[0];assert.equal(mergedPathCoverage({...model,active:p.ids},observations),'observed-complete');
});
test('byte limits and incomplete reads fail without emitting a truncated export',async()=>{
  await assert.rejects(serializeMergedExport(model,observations,read,{maxBytes:1}),ProjectionLimit);
  const output=await serializeMergedExport(model,observations,read);
  await assert.rejects(serializeMergedExport(model,observations,read,{maxBytes:Buffer.byteLength(output)-100}),ProjectionLimit);
  await assert.rejects(serializeMergedExport(model,observations,async function*(){}),/Incomplete/);
});

test('raw rendered observations and unverified excerpts are exported independently of canonical identities',async()=>{
  const renderedEvidence={legacy:[],observations:[{key:'obs',text:'unbound'}],excerpts:[{anchorId:'tail',identity:'unverified',text:'answer',sourceObservation:'obs'}]};
  const result=JSON.parse(await serializeMergedExport(model,observations,read,{renderedEvidence}));
  assert.deepEqual(result.renderedEvidence,renderedEvidence);
  assert.equal(result.capture.messageCount,4);
  assert.equal(Object.keys(result.messages).length,4);
  const rawOnly={source,title:'Raw',entities:[],active:[],paths:[]};
  const raw=JSON.parse(await serializeMergedExport(rawOnly,[],read,{renderedEvidence}));
  assert.equal(raw.coverage.activePath,'partial');
  assert.deepEqual(raw.messages,{});
  assert.deepEqual(raw.renderedEvidence,renderedEvidence);
});
