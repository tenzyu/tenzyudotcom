import {mkdir,cp} from 'node:fs/promises';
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
console.log(outdir);
