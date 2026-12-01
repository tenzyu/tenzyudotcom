import test from 'node:test';
import assert from 'node:assert/strict';
import {createLivePublisher} from '../src/live-sync.mjs';
test('an empty capture sends an authenticated heartbeat; network content is independent of DOM',async()=>{
  const sent=[],states=[];
  let source='waiting',time=0;
  const publish=createLivePublisher({getToken:async()=>'a'.repeat(64),now:()=>time,status:s=>states.push(s),
    read:(session,sequence)=>({session,sequence,conversationId:'00000000-0000-4000-8000-000000000001',title:'Example',generating:false,source,rows:[]}),
    request:opts=>{sent.push(JSON.parse(opts.data));opts.onload({status:200});}});
  await publish();assert.equal(sent.length,1);assert.match(states.at(-1),/Connected/);
  await publish();assert.equal(sent.length,1);
  source='observed-network';await publish();assert.equal(sent.length,2);assert.match(states.at(-1),/observed network/);
  time=16000;await publish();assert.equal(sent.length,3);
});
