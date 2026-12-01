import {stableJson} from '../../../packages/transcript-core/src/index.mjs';

export class ProjectionLimit extends Error {}

// Immutable observations are the authority; this projection can be rebuilt.
// Append in capture order. Each observation is read and normalized once.
export function createConversationProjection({maxBytes=128*1024*1024}={}){
  const entities=new Map(),paths=[],byId=new Map(),digests=new Set();
  let active=[],source,title='',bytes=0;const streamOwned=new Set();
  const account=value=>{
    bytes+=Buffer.byteLength(value);
    if(bytes>maxBytes)throw new ProjectionLimit('Conversation exceeds merge budget');
  };
  function append({snapshot,digest,keys}){
    if(digests.has(digest))return;
    if(source&&stableJson(source)!==stableJson(snapshot.source))throw new Error('Conversation identity mismatch');
    source=snapshot.source;title=snapshot.title;
    digests.add(digest);
    const local=new Map();
    const entity=messageId=>{
      if(local.has(messageId))return local.get(messageId);
      const message=snapshot.messages[messageId],key=keys?.[messageId]??stableJson(message);
      let found=entities.get(key);
      if(!found){
        account(stableJson(message));found={id:'e'+entities.size,message,observations:[],...(keys?{key}: {})};
        entities.set(key,found);byId.set(found.id,message.providerId);
      }
      const observation={digest,messageId};
      account(JSON.stringify(observation));
      found.observations.push(observation);
      local.set(messageId,found.id);
      return found.id;
    };
    const addPath=(path,label)=>{
      const ids=path.map(entity),record={digest,label,ids,exportedAt:snapshot.exportedAt};
      account(JSON.stringify(record));paths.push(record);
      return ids;
    };
    const streaming=snapshot.capture.method==='observed-stream';
    const next=addPath(snapshot.activePath,streaming?'Observed stream segment':'Active path');
    for(const revision of snapshot.revisions)revision.paths.forEach((path,i)=>addPath(path,'Revision '+snapshot.messages[revision.anchorMessageId].providerId+' / '+(i+1)));
    if(!next.length)return;
    if(streaming){
      // Stream segments establish chronology, not a complete provider graph.
      // Keep earlier history, suppress already-observed IDs, and let a later
      // complete GET replace the derived path.
      const positions=new Map(active.map((id,i)=>[byId.get(id),i]));
      for(const id of next){const providerId=byId.get(id),pos=positions.get(providerId);
        if(pos===undefined){positions.set(providerId,active.length);active.push(id);streamOwned.add(providerId);}
        else if(streamOwned.has(providerId))active[pos]=id;
      }return;
    }
    // A delayed complete GET may be an exact prefix of already committed
    // stream messages. Do not erase that newer suffix merely because GET is complete.
    const previousIds=active.map(id=>byId.get(id)),nextIds=next.map(id=>byId.get(id));
    const suffix=active.slice(next.length);
    if(snapshot.coverage.activePath==='observed-complete'&&suffix.length&&nextIds.every((id,i)=>id===previousIds[i])&&suffix.every(id=>streamOwned.has(byId.get(id)))){
      for(const id of next)streamOwned.delete(byId.get(id));active=[...next,...suffix];return;
    }
    for(const id of next)streamOwned.delete(byId.get(id));
    if(!active.length||snapshot.coverage.activePath==='observed-complete'){active=next;return;}
    const a=active.map(id=>byId.get(id)),b=next.map(id=>byId.get(id));
    const oldIds=new Set(a),newIds=new Set(b);
    const start=a.indexOf(b[0]);
    if(oldIds.size===a.length&&newIds.size===b.length&&start>=0&&a.length-start<=b.length&&
      a.slice(start).every((id,i)=>id===b[i])&&a.slice(0,start).every(id=>!newIds.has(id))){
      active=[...active.slice(0,start),...next];
    }else active=next;
  }
  return {append,value:()=>({source,title,entities:[...entities.values()],paths,active,
    coverage:'derived; original observation boundaries retained'})};
}
