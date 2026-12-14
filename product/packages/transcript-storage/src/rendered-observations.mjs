import {createHash} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {openStore} from './archive-db.mjs';

export const RENDERED_OBSERVATION_BYTES=64*1024*1024,RENDERED_OBSERVATION_LIMIT=4096;
const digest=(id,text,truncated)=>createHash('sha256').update(JSON.stringify([id,text,truncated])).digest('hex');

// Called within the live-frame transaction. Identity is content, not a
// provider message. Exact duplicates and heartbeats are no-ops.
export function recordRenderedObservation(db,frame,now){
  const tail=frame.renderedTail;
  if(!tail?.text.trim())return {saved:false,reason:'no-rendered-text'};
  const key=digest(frame.conversationId,tail.text,tail.truncated);
  if(db.prepare('SELECT 1 FROM rendered_observations WHERE key=?').get(key))return {saved:true,changed:false,key};
  const size=Buffer.byteLength(tail.text)+Buffer.byteLength(frame.title)+512;
  const totals=db.prepare('SELECT count(*) AS n,coalesce(sum(size),0) AS bytes FROM rendered_observations').get();
  if(totals.n>=RENDERED_OBSERVATION_LIMIT||totals.bytes+size>RENDERED_OBSERVATION_BYTES)return {saved:false,reason:'rendered-observation-budget'};
  db.prepare('INSERT INTO rendered_observations VALUES (?,?,?,?,?,?,?,?,?)').run(key,frame.conversationId,frame.title,new Date(now).toISOString(),frame.session,frame.sequence,+tail.truncated,gzipSync(tail.text),size);
  db.prepare("UPDATE settings SET value=CAST(value AS INTEGER)+1 WHERE key='archive-generation'").run();
  return {saved:true,changed:true,key};
}
export async function listRenderedObservations(directory,conversationId){
  const db=await openStore(directory);if(!db)return [];
  try{
    return db.prepare('SELECT key,conversation_id AS conversationId,title,observed_at AS observedAt,session,sequence,truncated,body FROM rendered_observations WHERE conversation_id=? ORDER BY observed_at,key').all(conversationId).map(({body,truncated,...r})=>{
      const text=gunzipSync(body,{maxOutputLength:96*1024}).toString('utf8');
      if(digest(r.conversationId,text,!!truncated)!==r.key)throw Error('Rendered observation integrity mismatch');
      return {...r,method:'rendered-dom',identity:'unverified',truncated:!!truncated,text};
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
