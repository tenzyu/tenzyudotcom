import test from 'node:test';
import assert from 'node:assert/strict';
import {directDownloadURL,findAttachmentCandidates} from '../src/attachment-prefetch.mjs';
import {createMessageJump,discoverRevision} from '../src/source-navigation.mjs';
const id='00000000-0000-4000-8000-000000000001',url='https://files.oaiusercontent.com/file-test?sig=x';
test('prefetch accepts only explicitly bound HTTPS provider file links',()=>{
  assert.equal(directDownloadURL(url,'file-test'),url);
  for(const value of ['https://evil.invalid/file-test','https://oaiusercontent.com.evil.invalid/file-test','http://files.oaiusercontent.com/file-test','https://files.oaiusercontent.com/file-other','https://chatgpt.com/backend-api/files/file-test'])assert.equal(directDownloadURL(value,'file-test'),null,value);
  const file={id:'file-test',name:'tiny.txt',size:3,mime:'text/plain'},part={kind:'file',availability:'reference-only',text:JSON.stringify(file)};
  const node={querySelectorAll:()=>[{href:url,textContent:'tiny.txt',getAttribute:()=>null}]};
  const snapshot={messages:{m0:{providerId:id,parts:[part]}}};
  assert.equal(findAttachmentCandidates({querySelector:()=>node},snapshot).length,1);
  file.size=256*1024+1;part.text=JSON.stringify(file);
  assert.equal(findAttachmentCandidates({querySelector:()=>node},snapshot).length,0);
});
test('source jump and revision discovery use exact message and read-only expansion',()=>{
  let jumps=0,clicks=0;const control={click:()=>clicks++};
  const document={querySelector:selector=>{assert.ok(selector.includes(id));return {scrollIntoView:()=>jumps++,querySelector:s=>{assert.ok(s.includes('aria-expanded="false"'));return control;}}}};
  const jump=createMessageJump();assert.equal(jump('#transcript-message='+id,document),true);assert.equal(jump('#transcript-message='+id,document),true);assert.equal(jumps,1);
  const snapshot={messages:{m0:{providerId:id}},revisions:[{anchorMessageId:'m0',coverage:'not-loaded'}]},session={};
  discoverRevision(document,snapshot,session);discoverRevision(document,snapshot,session);assert.equal(clicks,1);
});
