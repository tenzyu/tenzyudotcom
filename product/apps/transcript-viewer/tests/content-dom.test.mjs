import test from 'node:test';
import assert from 'node:assert/strict';
import {webURL} from '../src/content-dom.mjs';
test('link navigation is limited to credential-free absolute HTTP(S) URLs',()=>{
  for(const value of [null,undefined,{},'javascript:alert(1)','data:text/html,test','file:///etc/passwd','sandbox:/mnt/data/file.png','/api/archive','//example.com','https://user:pass@example.com','https://example.com\\@evil.test','https://example.com\n@evil.test','https://',' https://example.com','https://example.com/'+ 'x'.repeat(8192)])assert.equal(webURL(value),null,String(value));
  assert.equal(webURL('https://github.com/backnotprop/pstack'),'https://github.com/backnotprop/pstack');
  assert.equal(webURL('http://example.com/a?q=x#y'),'http://example.com/a?q=x#y');
  assert.equal(webURL('HTTPS://EXAMPLE.COM'),'https://example.com/');
});
