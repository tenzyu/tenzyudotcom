import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {mkdir,realpath,lstat,open} from 'node:fs/promises';
import {join} from 'node:path';
import {gzipSync,gunzipSync} from 'node:zlib';
import {semanticDigest,validateSnapshot,parseSnapshot} from '../../transcript-core/src/index.mjs';

const limit=64*1024*1024;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const pack=bytes=>gzipSync(bytes,{level:6});
const unpack=bytes=>gunzipSync(bytes,{maxOutputLength:limit});
const summaryOf=(snapshot,digest)=>({digest,source:snapshot.source,title:snapshot.title,createdAt:snapshot.createdAt,updatedAt:snapshot.updatedAt,exportedAt:snapshot.exportedAt,coverage:snapshot.coverage});
export async function openStore(directory,{create=false}={}){
  if(create)await mkdir(directory,{recursive:true,mode:0o700});
  const root=await realpath(directory),path=join(root,'.transcripts.sqlite3');
  if(create){try{const file=await open(path,'wx',0o600);await file.close();}catch(e){if(e.code!=='EEXIST')throw e;}}
  try{const stat=await lstat(path);if(!stat.isFile()||await realpath(path)!==path)throw Error('Unsafe archive database');}
  catch(e){if(!create&&e.code==='ENOENT')return null;throw e;}
  const db=new DatabaseSync(path,{readOnly:!create});
  try{
    db.exec('PRAGMA busy_timeout=5000;');
    if(create){
      db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
      db.exec('BEGIN IMMEDIATE');
      try{
        const version=db.prepare('PRAGMA user_version').get().user_version;
        if(version!==0&&version!==1)throw Error('Unsupported archive database version');
        if(version===0){
          db.exec('CREATE TABLE messages(id INTEGER PRIMARY KEY, hash TEXT NOT NULL UNIQUE, payload BLOB NOT NULL); CREATE TABLE observations(digest TEXT PRIMARY KEY, summary TEXT NOT NULL, header BLOB NOT NULL, refs BLOB NOT NULL, original BLOB) WITHOUT ROWID; CREATE TABLE labels(provider TEXT NOT NULL, conversation_id TEXT NOT NULL, group_name TEXT NOT NULL, tags TEXT NOT NULL, PRIMARY KEY(provider,conversation_id)) WITHOUT ROWID; CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) WITHOUT ROWID; PRAGMA user_version=1;');
        }
        db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e;}
    }else if(db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('Archive database not initialized or unsupported');
    return db;
  }catch(e){db.close();throw e;}
}
export async function writeObservation(directory,snapshot,{originalBytes=null}={}){
  validateSnapshot(snapshot);
  const raw=Buffer.from(JSON.stringify(snapshot));
  if(raw.length>limit||originalBytes?.length>limit)throw Error('Snapshot too large');
  const digest=await semanticDigest(snapshot);
  if(originalBytes&&await semanticDigest(parseSnapshot(new TextDecoder('utf-8',{fatal:true}).decode(originalBytes)))!==digest)throw Error('Original bytes differ from snapshot');
  const db=await openStore(directory,{create:true});
  try{
    db.exec('BEGIN IMMEDIATE');
    try{
      if(db.prepare('SELECT 1 FROM observations WHERE digest=?').get(digest)){db.exec('COMMIT');return {digest,created:false};}
      const exists=db.prepare('SELECT id FROM messages WHERE hash=?'),insert=db.prepare('INSERT INTO messages(hash,payload) VALUES (?,?)');
      const refs=Object.entries(snapshot.messages).map(([id,message])=>{
        const bytes=Buffer.from(JSON.stringify(message)),key=hash(bytes),found=exists.get(key);
        return [id,found?.id??Number(insert.run(key,pack(bytes)).lastInsertRowid)];
      });
      const header=JSON.stringify({...snapshot,messages:null});
      db.prepare('INSERT INTO observations VALUES (?,?,?,?,?)').run(digest,JSON.stringify(summaryOf(snapshot,digest)),pack(header),pack(JSON.stringify(refs)),originalBytes&&!raw.equals(originalBytes)?pack(originalBytes):null);
      db.exec('COMMIT');return {digest,created:true};
    }catch(e){db.exec('ROLLBACK');throw e;}
  }finally{db.close();}
}
function readMessage(db,key){
  const row=db.prepare('SELECT hash,payload FROM messages WHERE id=?').get(key);
  if(!row)throw Error('Missing archive message');
  const bytes=unpack(row.payload);if(hash(bytes)!==row.hash)throw Error('Archive message integrity mismatch');
  return JSON.parse(bytes.toString());
}
export async function getObservation(directory,digest){
  const db=await openStore(directory);if(!db)return null;
  try{
    const row=db.prepare('SELECT header,refs,original FROM observations WHERE digest=?').get(digest);if(!row)return null;
    const snapshot=JSON.parse(unpack(row.header));snapshot.messages=Object.fromEntries(JSON.parse(unpack(row.refs)).map(([id,key])=>[id,readMessage(db,key)]));
    if(await semanticDigest(snapshot)!==digest)throw Error('Archive observation integrity mismatch');
    const bytes=row.original?unpack(row.original):Buffer.from(JSON.stringify(snapshot));
    if(bytes.length>limit)throw Error('Snapshot too large');
    if(row.original&&await semanticDigest(parseSnapshot(new TextDecoder('utf-8',{fatal:true}).decode(bytes)))!==digest)throw Error('Original archive integrity mismatch');
    return {snapshot,bytes};
  }finally{db.close();}
}
export async function listObservations(directory,query=''){
  const db=await openStore(directory);if(!db)return [];
  try{
    const needle=query.toLowerCase(),matches=new Map();
    const rows=db.prepare(needle?'SELECT summary,refs FROM observations':'SELECT summary FROM observations').all();
    return rows.map(row=>{
      const summary=JSON.parse(row.summary);
      const match=!needle||[summary.title,summary.source.conversationId].some(s=>s.toLowerCase().includes(needle))||JSON.parse(unpack(row.refs)).some(([id,key])=>{
        if(id.toLowerCase().includes(needle))return true;
        if(!matches.has(key)){
          const m=readMessage(db,key),text=[m.providerId,m.role,m.parentProviderId??'',...m.parts.flatMap(p=>[p.kind,p.text,p.language??'',p.availability])];
          matches.set(key,text.some(s=>s.toLowerCase().includes(needle)));
        }
        return matches.get(key);
      });
      return {...summary,storage:'sqlite',match};
    });
  }finally{db.close();}
}
export async function getOrganization(directory){
  const db=await openStore(directory);if(!db)return {labels:[],sidebarWidth:258};
  try{return {labels:db.prepare('SELECT provider,conversation_id,group_name,tags FROM labels ORDER BY provider,conversation_id').all().map(r=>({source:{provider:r.provider,conversationId:r.conversation_id},group:r.group_name,tags:JSON.parse(r.tags)})),sidebarWidth:Number(db.prepare("SELECT value FROM settings WHERE key='sidebar-width'").get()?.value??258)};}finally{db.close();}
}
export async function setOrganization(directory,value){
  if(value?.kind==='labels'){
    const {source,group,tags}=value;
    if(!source||![source.provider,source.conversationId].every(s=>typeof s==='string'&&s.length>0&&s.length<=512)||typeof group!=='string'||group.length>100||!Array.isArray(tags)||tags.length>30||!tags.every(t=>typeof t==='string'&&t.trim().length>0&&t.length<=100))throw Error('Invalid organization labels');
    const db=await openStore(directory,{create:true});try{db.prepare('INSERT INTO labels VALUES (?,?,?,?) ON CONFLICT(provider,conversation_id) DO UPDATE SET group_name=excluded.group_name,tags=excluded.tags').run(source.provider,source.conversationId,group.trim(),JSON.stringify([...new Set(tags.map(t=>t.trim()))]));}finally{db.close();}
  }else if(value?.kind==='sidebar'&&Number.isSafeInteger(value.width)&&value.width>=180&&value.width<=650){
    const db=await openStore(directory,{create:true});try{db.prepare("INSERT INTO settings VALUES ('sidebar-width',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(value.width));}finally{db.close();}
  }else throw Error('Invalid organization update');
  return getOrganization(directory);
}
