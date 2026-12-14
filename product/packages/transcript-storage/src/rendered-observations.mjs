import {createHash} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {openStore} from './archive-db.mjs';
import {validateArtifact,ARTIFACT_MAX_BYTES} from '../../transcript-core/src/presentation-artifact.mjs';
import {renderedSurfaceText} from '../../transcript-core/src/rendered-surface.mjs';

export const RENDERED_OBSERVATION_BYTES=64*1024*1024,RENDERED_OBSERVATION_LIMIT=4096;
const digest=(id,body,truncated,format)=>createHash('sha256').update(JSON.stringify(format==='text-v1'?[id,body,truncated]:[id,format,body,truncated])).digest('hex');

// Called within the live-frame transaction. Identity is content, not a
// provider message. Exact duplicates and heartbeats are no-ops.
export function recordRenderedObservation(db,frame,now){
  const tail=frame.renderedTail;
  if(!tail?.text.trim())return {saved:false,reason:'no-rendered-text'};
  const format=tail.presentation?'presentation-v1':'text-v1',body=tail.presentation?JSON.stringify(tail.presentation):tail.text;
  const key=digest(frame.conversationId,body,tail.truncated,format);
  if(db.prepare('SELECT 1 FROM rendered_observations WHERE key=?').get(key))return {saved:true,changed:false,key,format};
  const size=Buffer.byteLength(body)+Buffer.byteLength(frame.title)+512;
  const totals=db.prepare('SELECT count(*) AS n,coalesce(sum(size),0) AS bytes FROM rendered_observations').get();
  if(totals.n>=RENDERED_OBSERVATION_LIMIT||totals.bytes+size>RENDERED_OBSERVATION_BYTES)return {saved:false,reason:'rendered-observation-budget'};
  db.prepare('INSERT INTO rendered_observations(key,conversation_id,title,observed_at,session,sequence,truncated,body,size,format) VALUES (?,?,?,?,?,?,?,?,?,?)').run(key,frame.conversationId,frame.title,new Date(now).toISOString(),frame.session,frame.sequence,+tail.truncated,gzipSync(body),size,format);
  db.prepare("UPDATE settings SET value=CAST(value AS INTEGER)+1 WHERE key='archive-generation'").run();
  return {saved:true,changed:true,key,format};
}
export async function listRenderedObservations(directory,conversationId){
  const db=await openStore(directory);if(!db)return [];
  try{
    return db.prepare('SELECT key,conversation_id AS conversationId,title,observed_at AS observedAt,session,sequence,truncated,body,format FROM rendered_observations WHERE conversation_id=? ORDER BY observed_at,key').all(conversationId).map(({body,truncated,...r})=>{
      const raw=gunzipSync(body,{maxOutputLength:ARTIFACT_MAX_BYTES}).toString('utf8');
      if(digest(r.conversationId,raw,!!truncated,r.format)!==r.key)throw Error('Rendered observation integrity mismatch');
      const presentation=r.format==='presentation-v1'?validateArtifact(JSON.parse(raw)):null;
      const text=presentation?renderedSurfaceText(presentation):raw;
      return {...r,method:'rendered-dom',identity:'unverified',truncated:!!truncated,text,...(presentation?{presentation}:{})};
    });
  }finally{db.close();}
}
export async function listRenderedOnlyConversations(directory,query=''){
  const db=await openStore(directory);if(!db)return [];
  try{
    return db.prepare(`SELECT conversationId,title,observedAt FROM (
      SELECT r.conversation_id AS conversationId,r.title,r.observed_at AS observedAt,
        row_number() OVER (PARTITION BY r.conversation_id ORDER BY r.observed_at DESC,r.key DESC) AS rank
      FROM rendered_observations r WHERE NOT EXISTS (
        SELECT 1 FROM observations o WHERE json_extract(o.summary,'$.source.provider')='chatgpt'
          AND json_extract(o.summary,'$.source.conversationId')=r.conversation_id
      )
    ) WHERE rank=1 ORDER BY observedAt DESC,conversationId`).all().filter(r=>r.title.toLowerCase().includes(query.toLowerCase()));
  }finally{db.close();}
}
