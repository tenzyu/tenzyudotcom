import {mkdir,cp,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const outdir=process.argv[2]??root+'dist';
await mkdir(outdir,{recursive:true});
const result=await Bun.build({
  entrypoints:['background','content','popup'].map(name=>root+'src/'+name+'.mjs'),
  outdir,target:'browser',format:'iife',naming:'[name].js',minify:false
});
if(!result.success)throw new Error(result.logs.map(String).join('\n'));
for(const file of ['manifest.json','popup.html','popup.css'])await cp(root+file,outdir+'/'+file);
const tap=await Bun.build({entrypoints:[root+'src/page-observer-entry.mjs'],target:'browser',format:'iife',minify:true});
if(!tap.success)throw new Error(tap.logs.map(String).join('\n'));
const user=await Bun.build({entrypoints:[root+'src/userscript.mjs'],target:'browser',format:'iife',minify:false,
  define:{__TRANSCRIPT_PAGE_TAP__:JSON.stringify(await tap.outputs[0].text())}});
if(!user.success)throw new Error(user.logs.map(String).join('\n'));
const metadata=`// ==UserScript==
// @name Transcript Archive
// @namespace tenzyu.com
// @version 0.2.2
// @description Archive viewed ChatGPT conversations locally
// @match https://chatgpt.com/*
// @run-at document-start
// @noframes
// @inject-into content
// @sandbox DOM
// @grant GM.getValue
// @grant GM.setValue
// @grant GM.deleteValue
// @grant GM.listValues
// @grant GM_xmlhttpRequest
// @grant GM_addElement
// @grant GM_registerMenuCommand
// @grant GM_info
// @connect 127.0.0.1
// ==/UserScript==
`;
await writeFile(outdir+'/transcript-exporter.user.js',metadata+await user.outputs[0].text());
console.log(outdir);
