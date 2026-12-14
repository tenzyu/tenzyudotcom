import {openStore} from './archive-db.mjs';
import {createHash} from 'node:crypto';
import {recordRenderedObservation} from './rendered-observations.mjs';
export const LIVE_BYTES=256*1024,LIVE_TTL=90000,LIVE_SESSIONS=8;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function validateLiveFrame(frame){
  if(!frame||!uuid.test(frame.session??'')||!uuid.test(frame.conversationId??'')||!Number.isSafeInteger(frame.sequence)||frame.sequence<1||typeof frame.title!=='string'||frame.title.length>512||typeof frame.generating!=='boolean'||!Array.isArray(frame.rows)||frame.rows.length>12)throw Error('Invalid live frame');
  const seen=new Set();
  for(const row of frame.rows){
    if(!uuid.test(row?.id??'')||seen.has(row.id)||!['user','assistant'].includes(row.role)||typeof row.text!=='string'||row.text.length>16000)throw Error('Invalid live row');
    seen.add(row.id);
  }
  // Store only fields in the live protocol, never arbitrary page objects.
  const source=frame.source??'rendered-preview';
  if(!['waiting','observed-network','rendered-preview','observed-stream'].includes(source)||source==='waiting'&&frame.rows.length||!['rendered-preview','observed-stream'].includes(source)&&frame.generating)throw Error('Invalid live source');
  const clean={conversationId:frame.conversationId,title:frame.title,generating:frame.generating,source,rows:frame.rows.map(({id,role,text})=>({id,role,text}))};
  if(frame.renderedTail!==undefined){const tail=frame.renderedTail;if(!tail||typeof tail.text!=='string'||tail.text.length>24000||typeof tail.truncated!=='boolean')throw Error('Invalid rendered text tail');clean.renderedTail={text:tail.text,truncated:tail.truncated};}
  const payload=JSON.stringify(clean);if(Buffer.byteLength(payload)>LIVE_BYTES)throw Error('Live frame too large');
  return {session:frame.session,sequence:frame.sequence,conversationId:clean.conversationId,payload};
}
export async function putLiveFrame(directory,frame,now=Date.now()){
  const value=validateLiveFrame(frame),db=await openStore(directory,{create:true});
  try{
    db.exec('BEGIN IMMEDIATE');
    try{
      db.prepare('DELETE FROM live_frames WHERE expires_at<=?').run(now);
      const old=db.prepare('SELECT sequence,payload,changed_at FROM live_frames WHERE session=?').get(value.session);
      if(old&&old.sequence>=value.sequence){db.exec('COMMIT');return {accepted:false};}
      const changed=old?.payload===value.payload?old.changed_at:now;
      if(!old&&db.prepare('SELECT count(*) AS n FROM live_frames').get().n>=LIVE_SESSIONS)throw Error('Too many live sessions');
      db.prepare('INSERT INTO live_frames VALUES (?,?,?,?,?,?) ON CONFLICT(session) DO UPDATE SET sequence=excluded.sequence,conversation_id=excluded.conversation_id,changed_at=excluded.changed_at,expires_at=excluded.expires_at,payload=excluded.payload').run(value.session,value.sequence,value.conversationId,changed,now+LIVE_TTL,value.payload);
      const renderedObservation=recordRenderedObservation(db,{...JSON.parse(value.payload),session:value.session,sequence:value.sequence},now);
      db.exec('COMMIT');return {accepted:true,renderedObservation};
    }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}
  }finally{db.close();}
}
export async function liveState(directory,now=Date.now()){
  const db=await openStore(directory);if(!db)return {generation:'0',revision:'',frames:[]};
  try{
    const generation=db.prepare("SELECT value FROM settings WHERE key='archive-generation'").get().value;
    const rows=db.prepare('SELECT conversation_id,changed_at,payload FROM live_frames WHERE expires_at>? ORDER BY changed_at DESC,session').all(now);
    const seen=new Set(),frames=[];
    for(const row of rows){if(seen.has(row.conversation_id))continue;seen.add(row.conversation_id);const {surface:discarded,...payload}=JSON.parse(row.payload);frames.push({...payload,changedAt:row.changed_at});}
    const revision=createHash('sha256').update(JSON.stringify(frames)).digest('hex');
    return {generation,revision,frames};
  }finally{db.close();}
}
