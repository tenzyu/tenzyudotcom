import test from 'node:test';
import assert from 'node:assert/strict';
import {timelineRows,activitySummary} from '../src/timeline.mjs';
const entry=(id,kind,text,extra={})=>({id,message:{role:kind==='tool-result'?'tool':'assistant',parts:[{kind,text,availability:'inline',...extra}]}});
const rows=[entry('1','markdown','prompt'),entry('2','tool-call',JSON.stringify({tool:'api_tool.call_tool',text:JSON.stringify({path:'/GitHub/link_123/fetch_file'})})),entry('3','tool-result',JSON.stringify({tool:'api_tool.call_tool',text:'result',omitted:true})),entry('4','markdown','answer'),entry('5','tool-call',JSON.stringify({tool:'search',text:'query'}))];
test('consecutive activity is grouped without merging across messages, with readable operation names',()=>{
 const all=timelineRows(rows);
 assert.deepEqual(all.map(r=>r.entries.map(e=>e.id)),[['1'],['2','3'],['4'],['5']]);
 assert.deepEqual(activitySummary(all[1].entries),{calls:1,results:1,omitted:1,tools:['GitHub / fetch_file']});
 assert.deepEqual(timelineRows(rows,{filter:'tools'}).map(r=>r.entries.map(e=>e.id)),[['2','3'],['5']]);
 assert.deepEqual(timelineRows(rows,{query:'answer'}).map(r=>r.id),['4']);
 assert.deepEqual(timelineRows(rows,{filter:'reading'}).map(r=>r.id),['1','4']);
});
