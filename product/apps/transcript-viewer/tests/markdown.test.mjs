import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {renderMarkdown} from '../src/markdown.mjs';
test('GFM is readable and untrusted markup cannot load resources or execute',()=>{
  const dom=new JSDOM('<main></main>');
  const d=dom.window.document,main=d.querySelector('main');
  main.append(renderMarkdown(d,'# Heading\n\n**bold**\n\n| A | B |\n| --- | --- |\n| one | two |\n\n- [x] done\n\n```js\nalert(1)\n```\n\n[link](https://example.invalid)\n\n![image](https://example.invalid/x)\n\n<script>bad()</script>\n<img src=x onerror=bad()>'));
  assert.equal(main.querySelector('h1').textContent,'Heading');
  assert.equal(main.querySelector('strong').textContent,'bold');
  assert.equal(main.querySelector('table td').textContent,'one');
  assert.equal(main.querySelector('pre code').textContent.trim(),'alert(1)');
  assert.ok(main.querySelector('input').checked&&main.querySelector('input').disabled);
  assert.equal(main.querySelectorAll('script,img,a,[src],[href],[onerror]').length,0);
  assert.ok(main.textContent.includes('<script>bad()</script>'));
  dom.window.close();
});
