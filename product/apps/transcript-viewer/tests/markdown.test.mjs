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
  assert.equal(main.querySelectorAll('script,img,[src],[onerror]').length,0);
  assert.equal(main.querySelector('a').href,'https://example.invalid/');
  assert.equal(main.querySelector('a').target,'_blank');
  assert.equal(main.querySelector('a').rel,'noopener noreferrer');
  assert.ok(main.textContent.includes('<script>bad()</script>'));
  dom.window.close();
});

test('archived rich layouts render static structure without executing actions or loading resources',()=>{
  const dom=new JSDOM('<main></main>'),d=dom.window.document,main=d.querySelector('main');
  main.append(renderMarkdown(d,'## Result\n\n<card><grid columns={2}><grid-item><caption>Latency</caption><title>20 ms</title></grid-item><grid-item><caption>Throughput</caption><text>200</text></grid-item></grid><row><button onClick={()=>alert(1)}>Apply</button><AsyncImage query="secret"/></row><svg viewBox="0 0 100 30"><rect x={0} y={0} width={100} height={30} fill="#123456"/><text x={50} y={20}>Graph</text></svg></card>'));
  assert.equal(main.querySelector('h2').textContent,'Result');
  assert.equal(main.querySelectorAll('.rich-grid-item').length,2);
  assert.equal(main.querySelector('.rich-title').textContent,'20 ms');
  assert.equal(main.querySelector('.rich-button').getAttribute('aria-disabled'),'true');
  assert.equal(main.querySelector('svg rect').getAttribute('fill'),'#123456');
  assert.equal(main.querySelector('svg text').textContent,'Graph');
  assert.equal(main.querySelectorAll('[onclick],[src],[href],script,img').length,0);
  assert.ok(!main.textContent.includes('<card>'));
  dom.window.close();
});
test('code examples retain source and arbitrary HTML remains inert',()=>{
  const dom=new JSDOM('<main></main>'),d=dom.window.document,main=d.querySelector('main');
  main.append(renderMarkdown(d,'\x60\x60\x60jsx\n<card><text>sample</text></card>\n\x60\x60\x60\n\n<card><text>actual</text><script>bad()</script><img src=x onerror=bad()></card>'));
  assert.ok(main.querySelector('pre code').textContent.includes('<card>'));
  assert.equal(main.querySelectorAll('.rich-card').length,1);
  assert.equal(main.querySelectorAll('script,img,[onerror]').length,0);
  dom.window.close();
});

test('unresolved dynamic geometry cannot silently produce a misleading partial SVG',()=>{
  const dom=new JSDOM('<main></main>'),d=dom.window.document,main=d.querySelector('main');
  main.append(renderMarkdown(d,'<card><svg viewBox="0 0 400 200"><rect x={position} y={10} width={40} height={30}/><text x={20} y={20}>{label}</text></svg><caption>Meaningful caption</caption></card>'));
  assert.equal(main.querySelectorAll('svg').length,0);
  assert.ok(main.textContent.includes('requires its resolved source view'));
  assert.ok(main.textContent.includes('Meaningful caption'));
  dom.window.close();
});
test('resolved SVG preserves coordinate system and font family',()=>{
  const dom=new JSDOM('<main></main>'),d=dom.window.document,main=d.querySelector('main');
  main.append(renderMarkdown(d,'<svg width={400} height={200}><g fontFamily="Noto Sans JP, sans-serif"><text x={30} y={50}>日本語</text></g></svg>'));
  assert.equal(main.querySelector('svg').getAttribute('viewBox'),'0 0 400 200');
  assert.equal(main.querySelector('g').getAttribute('font-family'),'Noto Sans JP, sans-serif');
  dom.window.close();
});

test('a materialized artifact replaces the exact source block without repeating prose',()=>{
  const dom=new JSDOM('<main></main>'),d=dom.window.document,main=d.querySelector('main');
  const source='Before\n\n<card><text>README.md</text><text>RESUME.md</text><text>design-contract.md</text></card>\n\nAfter';
  const artifact={version:1,node:['div',{},[['strong',{},['README.md']],['div',{},['RESUME.md']],['div',{},['design-contract.md']]]]};
  main.append(renderMarkdown(d,source,new Map([[1,artifact]])));
  assert.equal(main.querySelectorAll('.presentation-artifact').length,1);
  assert.equal(main.textContent.split('README.md').length,2);
  assert.ok(main.textContent.includes('Before')&&main.textContent.includes('After'));
  dom.window.close();
});

test('links are navigable only for explicit HTTP(S) URLs; source and code remain inert',()=>{
  const dom=new JSDOM('<main></main>'),d=dom.window.document,main=d.querySelector('main');
  main.append(renderMarkdown(d,'https://github.com/backnotprop/pstack\n\n[Unsafe](javascript:alert%281%29) [Relative](/api/archive) [Local file](file:///etc/passwd) [Credentials](https://user:pass@example.invalid) [Attachment](sandbox:/mnt/data/file.png)\n\n<Link url="https://example.invalid/docs">Docs</Link><Link url="data:text/html,test">Blocked</Link><Cite ref="unknown"/>\n\n\x60https://example.invalid/code\x60\n\n\x60\x60\x60sh\n  echo hello\n\x60\x60\x60'));
  assert.deepEqual([...main.querySelectorAll('a')].map(a=>a.href),['https://github.com/backnotprop/pstack','https://example.invalid/docs']);
  assert.ok([...main.querySelectorAll('a')].every(a=>a.rel==='noopener noreferrer'&&a.target==='_blank'));
  assert.equal(main.querySelector('code').textContent,'https://example.invalid/code');
  assert.equal(main.querySelector('.code-panel pre code').textContent,'  echo hello\n');
  assert.ok(main.querySelector('.code-panel button'));
  assert.ok(main.textContent.includes('Source not archived'));
  dom.window.close();
});
test('tables retain native table semantics; writing and code blocks have independent copy actions',()=>{
  const dom=new JSDOM('<main></main>'),d=dom.window.document,main=d.querySelector('main');
  main.append(renderMarkdown(d,'| A | B |\n| --- | --- |\n| one | two |\n\n<WritingBlock>**Draft text**</WritingBlock><CodeBlock language="ts">const x = 1;</CodeBlock>'));
  assert.ok(main.querySelector('.table-scroll table tbody td'));
  assert.equal(main.querySelector('.writing-panel strong').textContent,'Draft text');
  assert.equal(main.querySelector('.code-panel pre code').textContent,'const x = 1;');
  assert.equal(main.querySelectorAll('.content-copy').length,2);
  dom.window.close();
});

test('copy controls preserve code bytes and report clipboard failures',async()=>{
  const dom=new JSDOM('<main></main>'),d=dom.window.document,main=d.querySelector('main');
  let captured;
  Object.defineProperty(dom.window.navigator,'clipboard',{configurable:true,value:{writeText:async text=>{captured=text;}}});
  main.append(renderMarkdown(d,'<CodeBlock language="sh">  printf "hello"\n</CodeBlock>'));
  const button=main.querySelector('.content-copy');
  button.click();await Promise.resolve();await Promise.resolve();
  assert.equal(captured,'  printf "hello"\n');
  assert.equal(button.textContent,'Copied');
  Object.defineProperty(dom.window.navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw Error('denied');}}});
  button.click();await Promise.resolve();await Promise.resolve();
  assert.equal(button.textContent,'Copy failed');
  assert.ok(main.querySelector('[role=status]').textContent.includes('Clipboard unavailable'));
  dom.window.close();
});
