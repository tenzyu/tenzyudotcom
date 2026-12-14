import {createHash} from 'node:crypto';
import {openStore,getMessageContext} from './archive-db.mjs';
import {plainPrompt,evidenceAfterPrompt,cleanRenderedExcerpt,EVIDENCE_MAX_TEXT,EVIDENCE_MAX_BYTES} from '../../transcript-core/src/rendered-evidence.mjs';
const budget=64*1024*1024,limit=4096;
const hash=s=>createHash('sha256').update(s).digest('hex');
export async function putRenderedEvidence(directory,{digest,messageId,rendered},now=new Date().toISOString()){
  if(!/^[a-f0-9]{64}$/.test(digest??'')||!/^m[0-9]+$/.test(messageId??'')||typeof rendered!=='string'||rendered.length>EVIDENCE_MAX_TEXT||Buffer.byteLength(rendered)>EVIDENCE_MAX_BYTES)throw Error('Invalid rendered observation');
  const context=await getMessageContext(directory,digest,messageId),prompt=plainPrompt(context?.message);
  if(context?.source.provider!=='chatgpt'||!prompt)throw Error('Rendered observation has no durable user anchor');
  const text=evidenceAfterPrompt(rendered,prompt);if(!text)return {saved:false,reason:'not-aligned'};
  const anchorId=context.message.providerId,conversationId=context.source.conversationId,key=hash(JSON.stringify([conversationId,anchorId,prompt]));
  const db=await openStore(directory,{create:true});
  try{
    db.exec('BEGIN IMMEDIATE');
    try{
      const old=db.prepare('SELECT text FROM rendered_evidence WHERE key=?').get(key);
      if(old?.text===text){db.exec('COMMIT');return {saved:true,changed:false};}
      // A shorter transient render (virtualization/navigation) cannot destroy
      // previously observed bytes. Conflicting non-extension is rejected rather
      // than silently replacing an observation.
      if(old&&cleanRenderedExcerpt(old.text)&&!text.startsWith(old.text)){
        db.exec('COMMIT');return {saved:false,reason:'non-extension'};
      }
      const size=Buffer.byteLength(text)+Buffer.byteLength(prompt)+512;
      const totals=db.prepare('SELECT count(*) AS n,coalesce(sum(size),0) AS bytes FROM rendered_evidence').get();
      const prior=db.prepare('SELECT size FROM rendered_evidence WHERE key=?').get(key);
      if(!prior&&totals.n>=limit||totals.bytes-(prior?.size??0)+size>budget)throw Error('Rendered evidence budget exceeded');
      db.prepare('INSERT INTO rendered_evidence VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET text=excluded.text,observed_at=excluded.observed_at,size=excluded.size').run(key,conversationId,anchorId,prompt,text,now,size,digest);
      db.prepare("UPDATE settings SET value=CAST(value AS INTEGER)+1 WHERE key='archive-generation'").run();
      db.exec('COMMIT');return {saved:true,changed:true};
    }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}
  }finally{db.close();}
}
export async function listRenderedEvidence(directory,conversationId){
  const db=await openStore(directory);if(!db)return [];
  try{return db.prepare('SELECT key,anchor_id AS anchorId,prompt,text,observed_at AS observedAt,source_digest AS sourceDigest FROM rendered_evidence WHERE conversation_id=? ORDER BY observed_at,key').all(conversationId);}
  finally{db.close();}
}
