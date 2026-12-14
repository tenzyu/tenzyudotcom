import test from 'node:test';
import assert from 'node:assert/strict';
import {artifactBlocks} from '../src/rich-source.mjs';
import {validateArtifact} from '../src/presentation-artifact.mjs';
test('literal evidence excludes code and ambiguous small blocks',()=>{
  const source='Before\n\n<card><text>README.md</text><text>RESUME.md</text><text>design-contract.md</text></card>\n\nAfter';
  assert.deepEqual(artifactBlocks(source),[{index:1,anchors:['README.md','RESUME.md','design-contract.md']}]);
  assert.deepEqual(artifactBlocks('\x60\x60\x60jsx\n'+source+'\n\x60\x60\x60'),[]);
});
test('artifact contract rejects executable content and unresolved references',()=>{
  const ok={version:1,node:['div',{},[['strong',{},['README.md']],['svg',{viewBox:'0 0 100 50'},[['text',{x:'20',y:'20'},['Graph']]]]]]};
  assert.deepEqual(validateArtifact(ok,['README.md','Graph']),ok);
  assert.throws(()=>validateArtifact(ok,['Other message']));
  for(const node of [['script',{},['bad']],['div',{onclick:'bad'},[]],['svg',{viewBox:'0 0 10 10'},[['use',{href:'https://evil.invalid/x'},[]]]],['svg',{viewBox:'0 0 10 10'},[['use',{href:'#missing'},[]]]]])assert.throws(()=>validateArtifact({version:1,node}));
});
