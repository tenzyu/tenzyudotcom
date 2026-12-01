import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import assert from 'node:assert/strict';
import {writeObservation,createArchiveScanner,archiveUsage} from '../../../packages/transcript-storage/src/index.mjs';
import {getObservation,getMessage} from '../../../packages/transcript-storage/src/archive-db.mjs';
const root=await mkdtemp(join(tmpdir(),'transcript-benchmark-'));
const count=1000,measure=async fn=>{const start=performance.now();await fn();return performance.now()-start;};
const stats=values=>{const sorted=[...values].sort((a,b)=>a-b);return {median:sorted[Math.floor(sorted.length/2)],p95:sorted[Math.ceil(sorted.length*.95)-1]};};
const part=(kind,text)=>({kind,text,language:null,availability:'inline'});
const make=i=>({schemaVersion:1,id:String(i),source:{provider:'test',conversationId:'c'+i},title:'Conversation '+i,createdAt:null,updatedAt:null,exportedAt:'2026-01-01T00:00:00Z',capture:{method:'observed-network',freshness:'unverified',rawRecordCount:2},coverage:{activePath:'observed-complete',revisions:'not-loaded',assets:'unavailable'},messages:{
  m0:{providerId:'user-'+i,role:'user',createdAt:null,parentProviderId:null,hasVersions:false,parts:[part('markdown','日本語 query '+i)]},
  m1:{providerId:'tool-'+i,role:'tool',createdAt:null,parentProviderId:null,hasVersions:false,parts:[part('tool-result',JSON.stringify({tool:'fixture',text:('output example '+i+' ').repeat(256)+' needle-'+i,omitted:false}))]}
},activePath:['m0','m1'],revisions:[]});
try{
  const digests=[];const ingest=await measure(async()=>{for(let i=0;i<count;i++)digests.push((await writeObservation(root,make(i))).digest);});
  const scan=createArchiveScanner(root),listing=[],search=[],preview=[],payload=[];
  for(let i=0;i<21;i++){
    listing.push(await measure(async()=>assert.equal((await scan()).groups.length,count)));
    search.push(await measure(async()=>assert.equal((await scan('needle-999')).groups.length,1)));
    preview.push(await measure(async()=>{const result=await getObservation(root,digests[i],{preview:true});assert.equal(result.snapshot.messages.m1.parts[0].lazy,true);}));
    payload.push(await measure(async()=>assert.ok((await getMessage(root,digests[i],'m1')).parts[0].text.includes('needle-'+i))));
  }
  const usage=await archiveUsage(root);
  console.log(JSON.stringify({conversations:count,ingestMs:ingest,listingMs:stats(listing),searchMs:stats(search),previewMs:stats(preview),payloadMs:stats(payload),databaseBytes:usage.categories.database.bytes,rssBytes:process.memoryUsage().rss},null,2));
}finally{await rm(root,{recursive:true,force:true});}
