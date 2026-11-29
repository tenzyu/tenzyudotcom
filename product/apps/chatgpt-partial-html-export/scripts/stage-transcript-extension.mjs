import {mkdtemp,cp,readFile,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const source=fileURLToPath(new URL('../',import.meta.url));
const core=fileURLToPath(new URL('../../../packages/transcript-core/src/',import.meta.url));

export async function stageExtension(){
  const destination=await mkdtemp(join(tmpdir(),'chatgpt-transcript-extension-'));
  for(const folder of ['src','options','popup'])await cp(join(source,folder),join(destination,folder),{recursive:true});
  await mkdir(join(destination,'transcript-core'));
  for(const file of ['index.mjs','chatgpt.mjs'])await cp(join(core,file),join(destination,'transcript-core',file));
  const manifest=JSON.parse(await readFile(join(source,'manifest.json'),'utf8'));
  manifest.name='ChatGPT Transcript Export (experimental)';
  manifest.permissions.push('webRequest','webRequestBlocking');
  manifest.background.persistent=true;
  manifest.background.scripts.push('src/transcript-background.js');
  manifest.content_scripts[0].js.push('src/transcript-content.js');
  await writeFile(join(destination,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
  const popup=join(destination,'popup/popup.html');
  const html=await readFile(popup,'utf8');
  await writeFile(popup,html.replace('</body>','<script src="transcript-popup.js"></script></body>'));
  return destination;
}
if(process.argv[1]===fileURLToPath(import.meta.url))console.log(await stageExtension());
