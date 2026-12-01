import test from 'node:test';
import assert from 'node:assert/strict';
import {validateSurface} from '../src/presentation.mjs';
const surface=node=>({version:1,truncated:false,nodes:[node]});
test('presentation validates inert HTML and materialized SVG geometry',()=>{
  const s=surface(['div',{}, {'display':'grid'},[['svg',{viewBox:'0 0 100 40'},{},[['rect',{x:'20',width:'60',height:'30',fill:'red'},{},[]],['text',{x:'30',y:'20'},{},['Graph']]]]]]);
  assert.deepEqual(validateSurface(s),s);
});
test('presentation rejects active nodes, arbitrary URLs, CSS and oversized text',()=>{
  for(const node of [['script',{}, {},['alert(1)']],['div',{onclick:'bad'}, {},[]],['div',{}, {color:'url(https://evil.invalid)'},[]],['svg',{}, {},[['use',{href:'https://evil.invalid/a.svg#x'},{},[]]]],['iframe',{}, {},[]],['div',{}, {},['x'.repeat(16001)] ]])assert.throws(()=>validateSurface(surface(node)));
});
