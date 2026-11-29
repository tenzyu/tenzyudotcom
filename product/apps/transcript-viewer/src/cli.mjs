import {resolve} from 'node:path';
import {startViewer} from './server.mjs';
if(process.argv.length!==3){
  console.error('Usage: node product/apps/transcript-viewer/src/cli.mjs DIRECTORY');
  process.exitCode=2;
}else{
  const server=await startViewer(resolve(process.argv[2]),0);
  console.log('http://127.0.0.1:'+server.address().port);
}
