import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeConversation} from '../src/conversation.mjs';
function observed(digest,ids,contents,exportedAt,coverage='partial'){
  const messages=Object.fromEntries(ids.map((id,i)=>['m'+i,{providerId:id,role:'user',parts:[{kind:'markdown',text:contents[i]}]}]));
  return {digest,snapshot:{source:{provider:'chatgpt',conversationId:'c'},title:'Thread',exportedAt,coverage:{activePath:coverage},messages,activePath:Object.keys(messages),revisions:[]}};
}
test('overlapping observations merge, updated content retains old version, disconnected paths do not splice',()=>{
  const first=observed('a',['1','2'],['old','before'],'2026-01-01');
  const second=observed('b',['2','3'],['after','new'],'2026-01-02');
  const m=mergeConversation([second,first]),text=id=>m.entities.find(e=>e.id===id).message.parts[0].text;
  assert.deepEqual(m.active.map(text),['old','after','new']);
  assert.deepEqual(m.paths[0].ids.map(text),['old','before']);
  const unrelated=observed('c',['4'],['branch'],'2026-01-03');
  const n=mergeConversation([first,second,unrelated]);
  assert.deepEqual(n.active.map(id=>n.entities.find(e=>e.id===id).message.providerId),['4']);
});
test('complete observation supersedes earlier partial prefix',()=>{
  const a=observed('a',['1','2'],['a','b'],'2026-01-01');
  const b=observed('b',['2','3'],['b','c'],'2026-01-02','observed-complete');
  const m=mergeConversation([a,b]);
  assert.equal(m.active.length,2);
  assert.equal(m.entities.length,3);
});
