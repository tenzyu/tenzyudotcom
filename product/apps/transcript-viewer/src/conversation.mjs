import {stableJson} from '../../../packages/transcript-core/src/index.mjs';

// A merged read model is derived, never written back over observations.
// Extend only when contiguous shared provider IDs establish an unambiguous overlap.
export function mergeConversation(observations){
  const ordered=[...observations].sort((a,b)=>Date.parse(a.snapshot.exportedAt)-Date.parse(b.snapshot.exportedAt)||a.digest.localeCompare(b.digest));
  const entities=new Map(),paths=[];
  const entity=(message,digest)=>{
    const key=stableJson(message);
    let found=entities.get(key);
    if(!found){found={id:'e'+entities.size,message,observations:[]};entities.set(key,found);}
    if(!found.observations.includes(digest))found.observations.push(digest);
    return found.id;
  };
  const byId=new Map();
  const addPath=(snapshot,path,digest,label)=>{
    const ids=path.map(id=>entity(snapshot.messages[id],digest));
    paths.push({digest,label,ids});
    return ids;
  };
  let active=[];
  for(const {snapshot,digest} of ordered){
    const next=addPath(snapshot,snapshot.activePath,digest,'Active path');
    for(const revision of snapshot.revisions)revision.paths.forEach((path,i)=>addPath(snapshot,path,digest,'Revision '+snapshot.messages[revision.anchorMessageId].providerId+' / '+(i+1)));
    for(const entry of entities.values())byId.set(entry.id,entry.message.providerId);
    if(!next.length)continue;
    if(!active.length){active=next;continue;}
    // The latest observation wins within its observed span. Never splice
    // disconnected paths, conflicting suffixes, or repeated provider IDs.
    const a=active.map(id=>byId.get(id)),b=next.map(id=>byId.get(id));
    let best=0;
    if(new Set(a).size===a.length&&new Set(b).size===b.length){
      for(let n=Math.min(a.length,b.length);n>0;n--){
        if(a.slice(-n).every((id,i)=>id===b[i])){best=n;break;}
      }
    }
    if(snapshot.coverage.activePath==='observed-complete')active=next;
    else if(best&&a.slice(0,a.length-best).every(id=>!b.includes(id)))active=[...active.slice(0,active.length-best),...next];
    else active=next;
  }
  const latest=ordered.at(-1)?.snapshot;
  return {source:latest?.source,title:latest?.title??'',entities:[...entities.values()],paths,active,
    coverage:'derived; original observation boundaries retained'};
}
