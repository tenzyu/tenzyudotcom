import {stableJson} from '../../../packages/transcript-core/src/index.mjs';

// A merged read model is derived, never written back over observations.
// Extend only when contiguous shared provider IDs establish an unambiguous overlap.
export function mergeConversation(observations){
  const ordered=[...observations].sort((a,b)=>Date.parse(a.snapshot.exportedAt)-Date.parse(b.snapshot.exportedAt)||a.digest.localeCompare(b.digest));
  const entities=new Map(),paths=[],byId=new Map();
  const entity=(message,digest,messageId)=>{
    const key=stableJson(message);
    let found=entities.get(key);
    if(!found){found={id:'e'+entities.size,message,observations:[]};entities.set(key,found);byId.set(found.id,message.providerId);}
    if(!found.observations.some(o=>o.digest===digest&&o.messageId===messageId))found.observations.push({digest,messageId});
    return found.id;
  };
  const addPath=(snapshot,path,digest,label)=>{
    const ids=path.map(id=>entity(snapshot.messages[id],digest,id));
    paths.push({digest,label,ids,exportedAt:snapshot.exportedAt});
    return ids;
  };
  let active=[];
  for(const {snapshot,digest} of ordered){
    const next=addPath(snapshot,snapshot.activePath,digest,'Active path');
    for(const revision of snapshot.revisions)revision.paths.forEach((path,i)=>addPath(snapshot,path,digest,'Revision '+snapshot.messages[revision.anchorMessageId].providerId+' / '+(i+1)));
    if(!next.length)continue;
    if(!active.length){active=next;continue;}
    // The latest observation wins within its observed span. Never splice
    // disconnected paths, conflicting suffixes, or repeated provider IDs.
    const a=active.map(id=>byId.get(id)),b=next.map(id=>byId.get(id));
    let best=0;
    const oldIds=new Set(a),newIds=new Set(b);
    if(oldIds.size===a.length&&newIds.size===b.length){
      const start=a.indexOf(b[0]);
      if(start>=0&&a.length-start<=b.length&&a.slice(start).every((id,i)=>id===b[i]))best=a.length-start;
    }
    if(snapshot.coverage.activePath==='observed-complete')active=next;
    else if(best&&a.slice(0,a.length-best).every(id=>!newIds.has(id)))active=[...active.slice(0,active.length-best),...next];
    else active=next;
  }
  const latest=ordered.at(-1)?.snapshot;
  return {source:latest?.source,title:latest?.title??'',entities:[...entities.values()],paths,active,
    coverage:'derived; original observation boundaries retained'};
}
