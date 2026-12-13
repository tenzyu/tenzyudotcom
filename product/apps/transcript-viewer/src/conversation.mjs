import {stableJson} from '../../../packages/transcript-core/src/index.mjs';

export class ProjectionLimit extends Error {}

// Immutable observations are the authority; this projection can be rebuilt.
// Append in capture order. Each observation is read and normalized once.
export function createConversationProjection({maxBytes=128*1024*1024}={}){
  const entities=new Map(),paths=[],byId=new Map(),digests=new Set();
  let active=[],source,title='',bytes=0;const streamOwned=new Set();
  const networkBefore=new Map(),streamBefore=new Map(),parentBefore=new Map();
  const networkVersions=new Map(),streamVersions=new Map(),ambiguous=Symbol('ambiguous predecessor');
  // A partial first message is not a root. Only a complete observation can
  // assert a visible root. Conflicting predecessors are not resolved by recency.
  function remember(index,id,previous){
    if(!index.has(id))index.set(id,previous);
    else if(index.get(id)!==previous)index.set(id,ambiguous);
  }
  const version=id=>networkVersions.get(id)??streamVersions.get(id);
  function predecessor(id){
    if(networkBefore.has(id))return networkBefore.get(id);
    const parent=parentBefore.get(id);
    if(parent===ambiguous||version(parent)!==undefined)return parent;
    return streamBefore.get(id);
  }
  function recoverPrefix(next,nextIds){
    const seen=new Set(nextIds),prefix=[];
    let cursor=nextIds[0];
    for(;;){
      const previous=predecessor(cursor);
      if(previous==null||previous===ambiguous)break;
      // A cycle or an edge into the selected suffix is contradictory.
      if(seen.has(previous))return next;
      const entity=version(previous);
      if(entity===undefined)break;
      seen.add(previous);prefix.push(entity);cursor=previous;
    }
    return [...prefix.reverse(),...next];
  }
  function retainStreamSuffix(previous,selected){
    const ids=selected.map(id=>byId.get(id)),end=ids.at(-1);
    const old=previous.map(id=>byId.get(id)),anchor=old.indexOf(end);
    if(anchor<0||anchor===old.length-1||new Set(old).size!==old.length)return selected;
    const tail=previous.slice(anchor+1),selectedIds=new Set(ids);
    if(!tail.every(id=>streamOwned.has(byId.get(id))&&!selectedIds.has(byId.get(id))))return selected;
    // The older prefix must align in order; GET may add previously omitted
    // tool events. Do not retain a stream suffix from a different branch.
    let i=0;
    for(const id of ids)if(id===old[i])i++;
    return i===anchor+1?[...selected,...tail]:selected;
  }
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
      // Preserve provisional stream chronology independently of provider paths.
      const positions=new Map(active.map((id,i)=>[byId.get(id),i]));
      for(const id of next){const providerId=byId.get(id),pos=positions.get(providerId);
        streamVersions.set(providerId,id);
        if(pos===undefined){
          if(active.length)remember(streamBefore,providerId,byId.get(active.at(-1)));
          positions.set(providerId,active.length);active.push(id);streamOwned.add(providerId);
        }else if(streamOwned.has(providerId))active[pos]=id;
      }return;
    }
    const nextIds=next.map(id=>byId.get(id)),complete=snapshot.coverage.activePath==='observed-complete';
    for(const id of nextIds)streamOwned.delete(id);
    // Duplicate provider identities in an observed path cannot establish a
    // unique ancestry. Keep the original observation without splicing it.
    if(new Set(nextIds).size!==nextIds.length){active=next;return;}
    for(let i=0;i<next.length;i++){
      networkVersions.set(nextIds[i],next[i]);
      if(i)remember(networkBefore,nextIds[i],nextIds[i-1]);
    }
    if(complete)remember(networkBefore,nextIds[0],null);
    else {
      const parent=snapshot.messages[snapshot.activePath[0]].parentProviderId;
      if(parent!=null)remember(parentBefore,nextIds[0],parent);
    }
    // Reconstruct ancestry from ALL observed active paths, not merely the
    // immediately preceding projection. Latest GET remains the suffix authority.
    const selected=complete?next:recoverPrefix(next,nextIds);
    active=retainStreamSuffix(active,selected);
    for(const id of selected)if(networkVersions.get(byId.get(id))===id)streamOwned.delete(byId.get(id));
  }
  return {append,value:()=>({source,title,entities:[...entities.values()],paths,active,
    coverage:'derived; original observation boundaries retained'})};
}
