import test from 'node:test';
import assert from 'node:assert/strict';
import {tapResponse} from '../src/response-tap.mjs';
import {stageExtension} from '../scripts/stage-transcript-extension.mjs';
import {readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

function harness(limit=1000){
  const writes=[],bodies=[];
  let buffered=0,finished=0,disconnected=0,closed=0;
  const filter={write:data=>writes.push(Buffer.from(data)),disconnect:()=>disconnected++,close:()=>closed++};
  tapResponse(filter,{maxBytes:limit,reserve:n=>{buffered+=n;return true;},release:n=>{buffered-=n;},
    onBody:body=>bodies.push(body),onFinished:()=>finished++});
  return {filter,writes,bodies,stats:()=>({buffered,finished,disconnected,closed})};
}
test('forwards exact bytes and decodes UTF-8 across chunk boundaries',()=>{
  const h=harness(),body=Buffer.from('{"text":"日本語"}');
  for(const byte of body)h.filter.ondata({data:Uint8Array.of(byte).buffer});
  h.filter.onstop();
  assert.deepEqual(Buffer.concat(h.writes),body);
  assert.deepEqual(h.bodies,[body.toString()]);
  assert.deepEqual(h.stats(),{buffered:0,finished:1,disconnected:0,closed:1});
});
test('limit and abort stop observation without losing forwarded bytes',()=>{
  const h=harness(2);
  h.filter.ondata({data:Uint8Array.of(1,2,3).buffer});
  assert.deepEqual(Buffer.concat(h.writes),Buffer.from([1,2,3]));
  assert.equal(h.stats().disconnected,1);assert.equal(h.stats().buffered,0);
  assert.deepEqual(h.bodies,[]);
  const aborted=harness();
  aborted.filter.ondata({data:Uint8Array.of(1).buffer});aborted.filter.onerror();
  assert.equal(aborted.stats().buffered,0);assert.deepEqual(aborted.bodies,[]);
});
test('staged extension retains legacy scripts and isolates new permissions; model output is inert',async t=>{
  const dir=await stageExtension();t.after(()=>rm(dir,{recursive:true,force:true}));
  const manifest=JSON.parse(await readFile(join(dir,'manifest.json'),'utf8'));
  assert.ok(manifest.background.scripts.includes('src/background.js'));
  assert.ok(manifest.permissions.includes('webRequestBlocking'));
  const original=JSON.parse(await readFile(new URL('../manifest.json',import.meta.url),'utf8'));
  assert.ok(!original.permissions.includes('webRequestBlocking'));
  const model=await import(pathToFileURL(join(dir,'src/transcript-model.mjs')).href);
  const s=model.visibleSnapshot({conversationId:'synthetic',title:'<script>',rows:[{id:'2',role:'user',text:'<img src=x onerror=alert(1)> 日本語'}],id:'s',exportedAt:'2026-01-01T00:00:00Z'});
  assert.equal(s.coverage.activePath,'partial');
  assert.equal(s.messages.m0.createdAt,null);
  const html=model.snapshotHtml(s);
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!html.includes('<script>'));assert.ok(!html.includes('<img'));
});
