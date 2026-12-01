import {resolve} from 'node:path';
import {startViewer} from './server.mjs';
if(process.argv.length!==3){
  console.error('Usage: node product/apps/transcript-viewer/src/cli.mjs DIRECTORY');
  process.exitCode=2;
}else{
  console.error('Opening local transcript archive…');
  const server=await startViewer(resolve(process.argv[2]),0,{progress:message=>console.error(message)});
  console.log('http://127.0.0.1:'+server.address().port);
}
