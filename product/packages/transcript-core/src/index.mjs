const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const string = v => typeof v === 'string';
const nonempty = v => string(v) && v.length > 0;
const time = v => v === null || (string(v) && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v)));
const coverage = new Set(['observed-complete','partial','not-loaded','unavailable']);
const kinds = new Set(['markdown','code','writing-block','citation','image','file','unsupported','tool-call','tool-result','commentary']);
function check(ok, field) {
  if (!ok) throw new TypeError('Invalid transcript: ' + field);
}
function shape(v, keys, field) {
  check(object(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k)), field);
}

// Local message entity IDs distinguish different contents of a provider message.
export function validateSnapshot(s) {
  check(object(s) && s.schemaVersion === 1, 'unsupported schemaVersion');
  shape(s,['schemaVersion','id','source','title','createdAt','updatedAt','exportedAt','capture','coverage','messages','activePath','revisions'],'root');
  check(nonempty(s.id) && string(s.title) && time(s.createdAt) && time(s.updatedAt) &&
    time(s.exportedAt) && s.exportedAt !== null,'identity/timestamps');
  shape(s.source,['provider','conversationId'],'source');
  check(nonempty(s.source.provider) && nonempty(s.source.conversationId),'source identity');
  shape(s.capture,['method','freshness','rawRecordCount'],'capture');
  check(['observed-network','observed-stream','visible-dom'].includes(s.capture.method) &&
    ['unverified','stale','verified'].includes(s.capture.freshness) &&
    Number.isSafeInteger(s.capture.rawRecordCount) && s.capture.rawRecordCount >= 0,'capture values');
  shape(s.coverage,['activePath','revisions','assets'],'coverage');
  check(Object.values(s.coverage).every(v=>coverage.has(v)),'coverage values');
  check(object(s.messages),'messages');
  for(const [key,m] of Object.entries(s.messages)) {
    check(/^m[0-9]+$/.test(key),'local entity ID');
    shape(m,['providerId','role','createdAt','parentProviderId','parts','hasVersions'],'message');
    check(nonempty(m.providerId) && ['user','assistant','tool'].includes(m.role) && time(m.createdAt) &&
      (m.parentProviderId===null || nonempty(m.parentProviderId)) &&
      typeof m.hasVersions==='boolean' && Array.isArray(m.parts),'message values');
    for(const p of m.parts) {
      shape(p,['kind','text','language','availability'],'part');
      check(kinds.has(p.kind) && string(p.text) && (p.language===null || string(p.language)) &&
        ['inline','reference-only','unavailable'].includes(p.availability),'part values');
    }
  }
  const referenced=new Set(), anchors=new Set();
  function path(ids) {
    check(Array.isArray(ids) && new Set(ids).size===ids.length,'path');
    for(const id of ids) {
      check(string(id) && Object.hasOwn(s.messages,id),'path reference');
      referenced.add(id);
    }
  }
  path(s.activePath);
  check(Array.isArray(s.revisions),'revisions');
  for(const r of s.revisions) {
    shape(r,['anchorMessageId','paths','coverage'],'revision');
    check(string(r.anchorMessageId) && Object.hasOwn(s.messages,r.anchorMessageId) &&
      s.messages[r.anchorMessageId].hasVersions && !anchors.has(r.anchorMessageId) &&
      Array.isArray(r.paths) && ['partial','not-loaded'].includes(r.coverage) &&
      (r.coverage!=='not-loaded' || r.paths.length===0),'revision values');
    anchors.add(r.anchorMessageId);
    r.paths.forEach(path);
  }
  check(referenced.size===Object.keys(s.messages).length,'unreferenced entities');
  for(const [id,m] of Object.entries(s.messages)) check(!m.hasVersions || anchors.has(id),'missing revision anchor');
  return s;
}
export const parseSnapshot = json => validateSnapshot(JSON.parse(json));
export function stableJson(v) {
  if(Array.isArray(v)) return '['+v.map(stableJson).join(',')+']';
  if(object(v)) return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stableJson(v[k])).join(',')+'}';
  return JSON.stringify(v);
}
export function semanticPayload(s) {
  validateSnapshot(s);
  const {id,exportedAt,...rest}=s;
  return stableJson(rest);
}
export async function sha256Text(text) {
  const hash=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
}
export async function semanticDigest(s) {
  return sha256Text(semanticPayload(s));
}

export const isConversationMessage=m=>m.role!=='tool'&&!m.parts.some(p=>p.kind==='tool-call'||p.kind==='commentary');
