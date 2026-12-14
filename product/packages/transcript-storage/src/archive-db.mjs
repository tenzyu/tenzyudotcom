import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {mkdir,realpath,lstat,open} from 'node:fs/promises';
import {join} from 'node:path';
import {gzipSync,gunzipSync} from 'node:zlib';
import {groupPath} from '../../transcript-core/src/organization.mjs';
import {semanticDigest,validateSnapshot,parseSnapshot} from '../../transcript-core/src/index.mjs';

const limit=64*1024*1024,chunkSize=128,defaultBudget=4*1024**3;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const pack=bytes=>gzipSync(bytes,{level:6});
const unpack=bytes=>gunzipSync(bytes,{maxOutputLength:limit});
const decode=bytes=>JSON.parse(unpack(bytes));
const summaryOf=(s,digest)=>({digest,source:s.source,title:s.title,createdAt:s.createdAt,updatedAt:s.updatedAt,exportedAt:s.exportedAt,coverage:s.coverage});
const fields=m=>[m.providerId,m.role,m.parentProviderId??'',...m.parts.flatMap(p=>[p.kind,p.text,p.language??'',p.availability])];
const normalized=m=>fields(m).map(s=>s.toLowerCase());
function shortToken(s){return 'x'+[...s].map(c=>c.codePointAt(0).toString(16).padStart(6,'0')).join('');}
function shortTokens(texts){
  const set=new Set();
  for(const s of texts){let previous='';for(const c of s){set.add(c);if(previous)set.add(previous+c);previous=c;}}
  return [...set].map(shortToken).join(' ');
}
export function previewMessage(m){
  return {...m,parts:m.parts.map(p=>{
    if(!['tool-call','tool-result'].includes(p.kind))return p;
    let value;try{value=JSON.parse(p.text);}catch{}
    let label=null;
    if(typeof value?.text==='string'&&value.text.length<=65536){try{const parsed=JSON.parse(value.text);if(typeof parsed?.path==='string'&&parsed.path.length<=256)label=parsed.path;}catch{}}
    return {...p,text:JSON.stringify({tool:typeof value?.tool==='string'?value.tool:'',contentType:value?.contentType??null,text:label?JSON.stringify({path:label}):'',omitted:!!value?.omitted}),lazy:true};
  })};
}
function indexMessage(db,id,m){
  const texts=normalized(m);
  db.prepare('INSERT INTO search_long(rowid,body) VALUES (?,?)').run(id,texts.join('\u0001'));
  db.prepare('INSERT INTO search_short(rowid,body) VALUES (?,?)').run(id,shortTokens(texts));
  if(m.parts.some(p=>p.kind==='tool-call'||p.kind==='tool-result'))db.prepare('UPDATE messages SET preview=? WHERE id=?').run(pack(JSON.stringify(previewMessage(m))),id);
}
function writeChunks(db,kind,values){
  const ids=[],find=db.prepare('SELECT id FROM chunks WHERE hash=?'),insert=db.prepare('INSERT INTO chunks(hash,payload) VALUES (?,?)'),member=db.prepare('INSERT OR IGNORE INTO chunk_members(chunk_id,message_id) VALUES (?,?)');
  for(let i=0;i<values.length;i+=chunkSize){
    const slice=values.slice(i,i+chunkSize),data=JSON.stringify([kind,slice]),key=hash(data);
    const found=find.get(key);let id;
    if(found)id=found.id;
    else{id=Number(insert.run(key,pack(data)).lastInsertRowid);if(kind==='refs')for(const [,message] of slice)member.run(id,message);}
    ids.push(id);
  }
  return ids;
}
function readChunks(db,kind,ids){
  const get=db.prepare('SELECT hash,payload FROM chunks WHERE id=?');
  return ids.flatMap(id=>{
    const row=get.get(id);if(!row)throw Error('Missing archive chunk');
    const raw=unpack(row.payload);if(hash(raw)!==row.hash)throw Error('Archive chunk integrity mismatch');
    const [type,values]=JSON.parse(raw);if(type!==kind||!Array.isArray(values))throw Error('Invalid archive chunk');return values;
  });
}
function encodeObservation(db,digest,header,refs){
  const refIds=writeChunks(db,'refs',refs);
  const encoded={...header,activePath:writeChunks(db,'path',header.activePath),revisions:header.revisions.map(r=>({...r,paths:r.paths.map(path=>writeChunks(db,'path',path))}))};
  const link=db.prepare('INSERT OR IGNORE INTO observation_chunks(digest,chunk_id) VALUES (?,?)');
  for(const id of refIds)link.run(digest,id);
  return {header:pack(JSON.stringify(encoded)),refs:pack(JSON.stringify(refIds))};
}
function decodeObservation(db,row){
  const header=decode(row.header),refs=readChunks(db,'refs',decode(row.refs));
  header.activePath=readChunks(db,'path',header.activePath);
  header.revisions=header.revisions.map(r=>({...r,paths:r.paths.map(ids=>readChunks(db,'path',ids))}));
  return {header,refs};
}
function createLiveTable(db){
  db.exec("CREATE TABLE live_frames(session TEXT PRIMARY KEY,sequence INTEGER NOT NULL,conversation_id TEXT NOT NULL,changed_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,payload TEXT NOT NULL) WITHOUT ROWID; PRAGMA user_version=3;");
}
function createEvidenceTable(db){db.exec("CREATE TABLE IF NOT EXISTS rendered_evidence(key TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,anchor_id TEXT NOT NULL,prompt TEXT NOT NULL,text TEXT NOT NULL,observed_at TEXT NOT NULL,size INTEGER NOT NULL,source_digest TEXT NOT NULL) WITHOUT ROWID; CREATE INDEX IF NOT EXISTS rendered_evidence_conversation ON rendered_evidence(conversation_id); PRAGMA user_version=5;");}
function addFavorites(db){db.exec('ALTER TABLE labels ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0 CHECK(favorite IN (0,1)); PRAGMA user_version=6;');}
function createRenderedObservations(db){
  db.exec("CREATE TABLE IF NOT EXISTS rendered_observations(key TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,title TEXT NOT NULL,observed_at TEXT NOT NULL,session TEXT NOT NULL,sequence INTEGER NOT NULL,truncated INTEGER NOT NULL,body BLOB NOT NULL,size INTEGER NOT NULL) WITHOUT ROWID; CREATE INDEX IF NOT EXISTS rendered_observations_conversation ON rendered_observations(conversation_id,observed_at,key); PRAGMA user_version=7;");
}
function addRenderedFormat(db){
  if(!db.prepare('PRAGMA table_info(rendered_observations)').all().some(c=>c.name==='format'))
    db.exec("ALTER TABLE rendered_observations ADD COLUMN format TEXT NOT NULL DEFAULT 'text-v1' CHECK(format IN ('text-v1','presentation-v1'))");
  db.exec('PRAGMA user_version=8');
}
function migrate(db,version,progress){
  if(version===7){addRenderedFormat(db);return;}
  if(version===6){createRenderedObservations(db);addRenderedFormat(db);return;}
  if(version===5){addFavorites(db);createRenderedObservations(db);addRenderedFormat(db);return;}
  if(version===3||version===4){createEvidenceTable(db);addFavorites(db);createRenderedObservations(db);addRenderedFormat(db);return;}
  if(version===2){createLiveTable(db);createEvidenceTable(db);addFavorites(db);createRenderedObservations(db);addRenderedFormat(db);return;}
  if(version===0){
    db.exec('CREATE TABLE messages(id INTEGER PRIMARY KEY, hash TEXT NOT NULL UNIQUE, payload BLOB NOT NULL, preview BLOB); CREATE TABLE observations(digest TEXT PRIMARY KEY, summary TEXT NOT NULL, header BLOB NOT NULL, refs BLOB NOT NULL, original BLOB) WITHOUT ROWID; CREATE TABLE labels(provider TEXT NOT NULL, conversation_id TEXT NOT NULL, group_name TEXT NOT NULL, tags TEXT NOT NULL, PRIMARY KEY(provider,conversation_id)) WITHOUT ROWID; CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) WITHOUT ROWID;');
  }else if(version===1)db.exec('ALTER TABLE messages ADD COLUMN preview BLOB;');
  else throw Error('Unsupported archive database version');
  db.exec("CREATE VIRTUAL TABLE search_long USING fts5(body,content='',tokenize='trigram'); CREATE VIRTUAL TABLE search_short USING fts5(body,content='',detail=none,tokenize='ascii'); CREATE TABLE chunks(id INTEGER PRIMARY KEY,hash TEXT NOT NULL UNIQUE,payload BLOB NOT NULL); CREATE TABLE chunk_members(chunk_id INTEGER NOT NULL,message_id INTEGER NOT NULL,PRIMARY KEY(chunk_id,message_id)) WITHOUT ROWID; CREATE INDEX chunk_members_message ON chunk_members(message_id,chunk_id); CREATE TABLE observation_chunks(digest TEXT NOT NULL,chunk_id INTEGER NOT NULL,PRIMARY KEY(digest,chunk_id)) WITHOUT ROWID; CREATE INDEX observation_chunks_chunk ON observation_chunks(chunk_id,digest);");
  if(version===1){
    const through=db.prepare('SELECT coalesce(max(id),0) AS n FROM messages').get().n;
    if(through>0){const set=db.prepare('INSERT INTO settings(key,value) VALUES (?,?)');set.run('index-through',String(through));set.run('index-cursor','0');}
    progress?.('Converting observation references; full-text indexing will continue after startup.');
    // Keyset iteration avoids holding every compressed observation in memory.
    const next=db.prepare('SELECT digest,header,refs FROM observations WHERE digest>? ORDER BY digest LIMIT 1');
    let cursor='',converted=0;const total=db.prepare('SELECT count(*) AS n FROM observations').get().n;
    for(;;){const row=next.get(cursor);if(!row)break;cursor=row.digest;const encoded=encodeObservation(db,row.digest,decode(row.header),decode(row.refs));db.prepare('UPDATE observations SET header=?,refs=? WHERE digest=?').run(encoded.header,encoded.refs,row.digest);if(++converted%100===0)progress?.('Converted '+converted+'/'+total+' observations');}
  }
  db.exec("CREATE INDEX observation_source ON observations(json_extract(summary,'$.source.provider'),json_extract(summary,'$.source.conversationId')); CREATE TABLE prefetch_receipts(day TEXT NOT NULL,ref TEXT NOT NULL,size INTEGER NOT NULL,PRIMARY KEY(day,ref)) WITHOUT ROWID; INSERT INTO settings(key,value) VALUES ('archive-generation','1'); PRAGMA user_version=2;");
  createLiveTable(db);
  createEvidenceTable(db);
  addFavorites(db);
  createRenderedObservations(db);
  addRenderedFormat(db);
}
export function databaseBudget(){
  const value=Number(process.env.TRANSCRIPT_DATABASE_MAX_BYTES??defaultBudget);
  if(!Number.isSafeInteger(value)||value<16*1024**2)throw Error('Invalid TRANSCRIPT_DATABASE_MAX_BYTES');
  return value;
}
const schemaVersion=8,initializationDeadlineMs=10*60*1000;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const busy=error=>Number.isInteger(error?.errcode)&&[5,6].includes(error.errcode&255);
async function retryBusy(operation,deadline,progress){
  let delay=100;
  for(;;){
    try{return operation();}
    catch(error){
      if(!busy(error))throw error;
      if(delay===100)progress?.('Waiting for the archive database writer lock…');
      if(performance.now()>=deadline)throw new Error('Archive database remained locked for 10 minutes; stop other archive processes and retry',{cause:error});
      await sleep(Math.min(delay,Math.max(0,deadline-performance.now())));
      delay=Math.min(1000,delay*2);
    }
  }
}
export async function openStore(directory,{create=false,progress}={}){
  if(create)await mkdir(directory,{recursive:true,mode:0o700});
  const root=await realpath(directory),path=join(root,'.transcripts.sqlite3');
  if(create){try{const file=await open(path,'wx',0o600);await file.close();}catch(e){if(e.code!=='EEXIST')throw e;}}
  try{const stat=await lstat(path);if(!stat.isFile()||await realpath(path)!==path)throw Error('Unsafe archive database');}
  catch(e){if(!create&&e.code==='ENOENT')return null;throw e;}
  const db=new DatabaseSync(path,{readOnly:!create});
  try{
    db.exec('PRAGMA busy_timeout=1000;');
    const deadline=performance.now()+initializationDeadlineMs;
    const version=()=>db.prepare('PRAGMA user_version').get().user_version;
    if(create){
      // Do not reissue a journal-mode transition for each normal connection.
      await retryBusy(()=>{
        if(db.prepare('PRAGMA journal_mode').get().journal_mode!=='wal'){
          if(db.prepare('PRAGMA journal_mode=WAL').get().journal_mode!=='wal')throw Error('Archive requires WAL mode');
        }
        db.exec('PRAGMA synchronous=FULL;');
      },deadline);
      if(await retryBusy(version,deadline)!==schemaVersion){
        // A different process may be rebuilding the FTS index. Wait without
        // holding a read transaction; recheck the schema under the writer lock.
        await retryBusy(()=>{
          if(version()!==schemaVersion){
            db.exec('BEGIN IMMEDIATE');
            try{
              const current=version();
              if(current!==schemaVersion){progress?.('Upgrading archive schema '+current+' → '+schemaVersion);migrate(db,current,progress);}
              db.exec('COMMIT');
            }catch(error){
              if(db.isTransaction)db.exec('ROLLBACK');
              throw error;
            }
          }
        },deadline,progress);
      }
      const pages=Math.floor(databaseBudget()/db.prepare('PRAGMA page_size').get().page_size);
      await retryBusy(()=>db.exec('PRAGMA max_page_count='+pages),deadline);
    }else if(await retryBusy(version,deadline)!==schemaVersion)throw Error('Archive requires schema migration');
    db.exec('PRAGMA busy_timeout=5000;');
    return db;
  }catch(e){db.close();throw e;}
}
export async function initializeArchive(directory,{progress}={}){const db=await openStore(directory,{create:true,progress});db.close();}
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
      if(db.prepare('PRAGMA page_count').get().page_count*db.prepare('PRAGMA page_size').get().page_size>databaseBudget())throw Error('Archive database budget exceeded');
      const exists=db.prepare('SELECT id FROM messages WHERE hash=?'),insert=db.prepare('INSERT INTO messages(hash,payload) VALUES (?,?)');
      const refs=Object.entries(snapshot.messages).map(([id,message])=>{
        const bytes=Buffer.from(JSON.stringify(message)),key=hash(bytes),found=exists.get(key);
        if(found)return [id,found.id];
        const messageId=Number(insert.run(key,pack(bytes)).lastInsertRowid);indexMessage(db,messageId,message);return [id,messageId];
      });
      const {header,refs:encoded}=encodeObservation(db,digest,{...snapshot,messages:null},refs);
      db.prepare('INSERT INTO observations VALUES (?,?,?,?,?)').run(digest,JSON.stringify(summaryOf(snapshot,digest)),header,encoded,originalBytes&&!raw.equals(originalBytes)?pack(originalBytes):null);
      db.prepare("UPDATE settings SET value=CAST(value AS INTEGER)+1 WHERE key='archive-generation'").run();
      db.exec('COMMIT');return {digest,created:true};
    }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}
  }finally{db.close();}
}
function verifiedMessageBytes(row){
  if(!row)throw Error('Missing archive message');
  const bytes=unpack(row.payload);if(hash(bytes)!==row.hash)throw Error('Archive message integrity mismatch');
  return bytes;
}
function readMessage(db,key){
  return JSON.parse(verifiedMessageBytes(db.prepare('SELECT hash,payload FROM messages WHERE id=?').get(key)).toString());
}

// Internal content-addressed reader: a projection supplies keys from the archive,
// never from an HTTP client. One indexed lookup per selected event, no repeated
// observation decoding or hydration of discarded branches.
export async function* readMessagePayloads(directory,keys){
  const db=await openStore(directory);
  if(!db)throw Error('Archive unavailable');
  try{
    const get=db.prepare('SELECT hash,payload FROM messages WHERE hash=?');
    for(const key of keys)yield verifiedMessageBytes(get.get(key));
  }finally{db.close();}
}
export async function getObservation(directory,digest,{preview=false}={}){
  const db=await openStore(directory);if(!db)return null;
  try{
    const row=db.prepare(preview?'SELECT header,refs FROM observations WHERE digest=?':'SELECT header,refs,original FROM observations WHERE digest=?').get(digest);if(!row)return null;
    const {header:snapshot,refs}=decodeObservation(db,row);
    if(preview){
      const get=db.prepare('SELECT hash,preview FROM messages WHERE id=?'),keys={};
      snapshot.messages=Object.fromEntries(refs.map(([id,key])=>{const m=get.get(key);if(!m)throw Error('Missing archive preview');keys[id]=m.hash;return [id,m.preview?decode(m.preview):previewMessage(readMessage(db,key))];}));
      return {snapshot,keys};
    }
    snapshot.messages=Object.fromEntries(refs.map(([id,key])=>[id,readMessage(db,key)]));
    if(await semanticDigest(snapshot)!==digest)throw Error('Archive observation integrity mismatch');
    const bytes=row.original?unpack(row.original):Buffer.from(JSON.stringify(snapshot));
    if(bytes.length>limit)throw Error('Snapshot too large');
    if(row.original&&await semanticDigest(parseSnapshot(new TextDecoder('utf-8',{fatal:true}).decode(bytes)))!==digest)throw Error('Original archive integrity mismatch');
    return {snapshot,bytes};
  }finally{db.close();}
}
export async function getMessageContext(directory,digest,localId){
  const db=await openStore(directory);if(!db)return null;
  try{
    const row=db.prepare('SELECT refs,summary FROM observations WHERE digest=?').get(digest);if(!row)return null;
    const ref=readChunks(db,'refs',decode(row.refs)).find(([id])=>id===localId);
    return ref?{source:JSON.parse(row.summary).source,message:readMessage(db,ref[1])}:null;
  }finally{db.close();}
}
export async function getMessage(directory,digest,localId){return (await getMessageContext(directory,digest,localId))?.message??null;}
export class SearchIndexBuilding extends Error {constructor(){super('Search index is building. Conversation browsing is available.');}}
function indexBounds(db){const get=db.prepare('SELECT value FROM settings WHERE key=?');const through=get.get('index-through');return through?{through:Number(through.value),cursor:Number(get.get('index-cursor').value)}:null;}
export async function searchIndexStatus(directory){const db=await openStore(directory);if(!db)return null;try{return indexBounds(db);}finally{db.close();}}
export async function rebuildIndexBatch(directory){
  const db=await openStore(directory,{create:true});
  try{
    db.exec('BEGIN IMMEDIATE');
    try{
      const bounds=indexBounds(db);if(!bounds){db.exec('COMMIT');return null;}
      const rows=db.prepare('SELECT id,hash,payload FROM messages WHERE id>? AND id<=? ORDER BY id LIMIT 8').all(bounds.cursor,bounds.through);
      let cursor=bounds.cursor;
      for(const row of rows){const raw=unpack(row.payload);if(hash(raw)!==row.hash)throw Error('Archive message integrity mismatch');indexMessage(db,row.id,JSON.parse(raw));cursor=row.id;}
      const done=!rows.length||cursor>=bounds.through;
      if(done){db.exec("DELETE FROM settings WHERE key IN ('index-through','index-cursor'); UPDATE settings SET value=CAST(value AS INTEGER)+1 WHERE key='archive-generation';");}
      else db.prepare("UPDATE settings SET value=? WHERE key='index-cursor'").run(String(cursor));
      db.exec('COMMIT');return done?null:{through:bounds.through,cursor};
    }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}
  }finally{db.close();}
}
function searchIds(db,query){
  if(indexBounds(db))throw new SearchIndexBuilding();
  const needle=query.toLowerCase();if(!needle||/[\u0000\u0001]/.test(needle))return [];
  const short=[...needle].length<3;
  const expression=short?shortToken(needle):'"'+needle.replaceAll('"','""')+'"';
  return db.prepare('SELECT rowid FROM '+(short?'search_short':'search_long')+' WHERE '+(short?'search_short':'search_long')+' MATCH ?').all(expression).map(r=>r.rowid);
}
export async function searchMessageKeys(directory,query){
  const db=await openStore(directory);if(!db)return [];
  try{const get=db.prepare('SELECT hash FROM messages WHERE id=?');return searchIds(db,query).map(id=>get.get(id).hash);}finally{db.close();}
}
export async function listObservations(directory,query='',source=null){
  const db=await openStore(directory);if(!db)return [];
  try{
    const needle=query.toLowerCase(),matches=new Set();
    if(needle){
      const ids=searchIds(db,needle),get=db.prepare('SELECT DISTINCT o.digest FROM chunk_members m JOIN observation_chunks o ON o.chunk_id=m.chunk_id WHERE m.message_id=?');
      for(const id of ids)for(const row of get.iterate(id))matches.add(row.digest);
    }
    const rows=source?db.prepare("SELECT digest,summary FROM observations WHERE json_extract(summary,'$.source.provider')=? AND json_extract(summary,'$.source.conversationId')=?").all(source.provider,source.conversationId):db.prepare('SELECT digest,summary FROM observations').all();
    return rows.map(row=>{
      const summary=JSON.parse(row.summary);
      const match=!needle||matches.has(row.digest)||[summary.title,summary.source.conversationId].some(s=>s.toLowerCase().includes(needle));
      return {...summary,match};
    });
  }finally{db.close();}
}
export async function getOrganization(directory){
  const db=await openStore(directory);if(!db)return {labels:[],sidebarWidth:258};
  try{return {labels:db.prepare('SELECT provider,conversation_id,group_name,tags,favorite FROM labels ORDER BY provider,conversation_id').all().map(r=>({source:{provider:r.provider,conversationId:r.conversation_id},group:r.group_name,tags:JSON.parse(r.tags),favorite:!!r.favorite})),sidebarWidth:Number(db.prepare("SELECT value FROM settings WHERE key='sidebar-width'").get()?.value??258)};}finally{db.close();}
}
export async function setOrganization(directory,value){
  if(value?.kind==='labels'){
    const {source,group,tags}=value;
    if(!source||![source.provider,source.conversationId].every(s=>typeof s==='string'&&s.length>0&&s.length<=512)||typeof group!=='string'||group.length>100||!Array.isArray(tags)||tags.length>30||!tags.every(t=>typeof t==='string'&&t.trim().length>0&&t.length<=100))throw Error('Invalid organization labels');
    const db=await openStore(directory,{create:true});try{db.prepare('INSERT INTO labels(provider,conversation_id,group_name,tags) VALUES (?,?,?,?) ON CONFLICT(provider,conversation_id) DO UPDATE SET group_name=excluded.group_name,tags=excluded.tags').run(source.provider,source.conversationId,groupPath(group),JSON.stringify([...new Set(tags.map(t=>t.trim()))]));}finally{db.close();}
  }else if(value?.kind==='favorite'){
    const {source,favorite}=value;
    if(!source||![source.provider,source.conversationId].every(s=>typeof s==='string'&&s.length>0&&s.length<=512)||typeof favorite!=='boolean')throw Error('Invalid favorite update');
    const db=await openStore(directory,{create:true});try{db.prepare("INSERT INTO labels(provider,conversation_id,group_name,tags,favorite) VALUES (?,?,'','[]',?) ON CONFLICT(provider,conversation_id) DO UPDATE SET favorite=excluded.favorite").run(source.provider,source.conversationId,Number(favorite));}finally{db.close();}
  }else if(value?.kind==='sidebar'&&Number.isSafeInteger(value.width)&&value.width>=180&&value.width<=650){
    const db=await openStore(directory,{create:true});try{db.prepare("INSERT INTO settings VALUES ('sidebar-width',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(value.width));}finally{db.close();}
  }else throw Error('Invalid organization update');
  return getOrganization(directory);
}

export async function archiveGeneration(directory){
  const db=await openStore(directory);if(!db)return '0';
  try{return db.prepare("SELECT value FROM settings WHERE key='archive-generation'").get().value;}finally{db.close();}
}
export const PREFETCH_MAX_BYTES=256*1024,PREFETCH_DAILY_BYTES=16*1024*1024;
export async function reservePrefetch(directory,reference){
  if(!Number.isSafeInteger(reference.size)||reference.size<0||reference.size>PREFETCH_MAX_BYTES)throw Error('Attachment exceeds prefetch limit');
  const db=await openStore(directory,{create:true}),day=new Date().toISOString().slice(0,10);
  try{
    db.exec('BEGIN IMMEDIATE');
    try{
      db.prepare('DELETE FROM prefetch_receipts WHERE day<?').run(day);
      const previous=db.prepare('SELECT size FROM prefetch_receipts WHERE day=? AND ref=?').get(day,reference.key);
      const used=db.prepare('SELECT coalesce(sum(size),0) AS bytes FROM prefetch_receipts WHERE day=?').get(day).bytes;
      if(!previous&&used+reference.size>PREFETCH_DAILY_BYTES)throw Error('Daily attachment prefetch budget exceeded');
      if(!previous)db.prepare('INSERT INTO prefetch_receipts VALUES (?,?,?)').run(day,reference.key,reference.size);
      db.exec('COMMIT');
    }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}
  }finally{db.close();}
}
