import {parentPort,workerData} from 'node:worker_threads';
import {rebuildIndexBatch} from '../../../packages/transcript-storage/src/archive-db.mjs';
let batches=0;
for(;;){
  const pending=await rebuildIndexBatch(workerData);
  if(!pending){parentPort.postMessage('Search index ready');break;}
  if(++batches%10===1)parentPort.postMessage('Search index: '+pending.cursor+'/'+pending.through+' message IDs');
  await new Promise(resolve=>setTimeout(resolve,30));
}
