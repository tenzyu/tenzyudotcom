import {stableJson} from '../../../packages/transcript-core/src/index.mjs';

export class ProjectionLimit extends Error {}

// Immutable observations are the authority; this projection can be rebuilt.
// Append in capture order. Each observation is read and normalized once.
export function createConversationProjection({maxBytes=128*1024*1024}={}){
  const entities=new Map(),paths=[],byId=new Map(),digests=new Set(),nativeDigests=new Set();
  let active=[],source,title='',bytes=0;const streamOwned=new Set();
  const networkBefore=new Map(),streamBefore=new Map(),parentBefore=new Map();
  const networkVersions=new Map(),streamVersions=new Map(),ambiguous=Symbol('ambiguous predecessor');
  let reducedNetwork=null;
  // A partial first message is not a root. Only a complete observation can
  // assert a visible root. Conflicting predecessors are not resolved by recency.
  function remember(index,id,previous){
    if(!index.has(id))index.set(id,previous);
    else if(index.get(id)!==previous)index.set(id,ambiguous);
  }
  function rememberNetwork(id,previous){
    let choices=networkBefore.get(id);
    if(!choices){choices=new Set();networkBefore.set(id,choices);}
    if(!choices.has(previous)){choices.add(previous);reducedNetwork=null;}
  }
  const version=id=>networkVersions.get(id)??streamVersions.get(id);
  // Adjacent observed events are order evidence, not necessarily immediate
  // provider parents. A denser observation may refine an earlier edge A -> C
  // into A -> B -> C. Resolve only candidates on one proven ancestry chain.
  function reduceNetwork(){
    const degree=new Map(),successors=new Map(),queue=[];
    for(const id of networkVersions.keys()){
      let incoming=0;
      for(const previous of networkBefore.get(id)??[]){
        if(previous===null)continue;
        incoming++;
        let next=successors.get(previous);
        if(!next){next=[];successors.set(previous,next);}
        next.push(id);
      }
      degree.set(id,incoming);if(!incoming)queue.push(id);
    }
    const resolved=new Map(),lineage=new Map();
    // Binary lifting bounds ancestry checks even when many observations insert
    // events between the same anchors. Ambiguous nodes start separate chains.
    function isAncestor(ancestor,descendant){
      let distance=lineage.get(descendant).depth-lineage.get(ancestor).depth;
      if(distance<0)return false;
      for(let bit=0;distance;bit++,distance=Math.floor(distance/2)){
        if(distance%2)descendant=lineage.get(descendant).jumps[bit];
      }
      return descendant===ancestor;
    }
    for(let i=0;i<queue.length;i++){
      const id=queue[i],choices=networkBefore.get(id);
      let previous;
      if(choices?.size===1)previous=choices.values().next().value;
      else if(choices?.size>1){
        previous=ambiguous;
        if(!choices.has(null)){
          let closest;
          for(const p of choices)if(closest===undefined||lineage.get(p).depth>lineage.get(closest).depth)closest=p;
          if([...choices].every(p=>isAncestor(p,closest)))previous=closest;
        }
      }
      resolved.set(id,previous);
      const parent=lineage.get(previous),jumps=parent?[previous]:[];
      for(let bit=1;bit<=jumps.length;bit++){
        const ancestor=lineage.get(jumps[bit-1]).jumps[bit-1];
        if(ancestor===undefined)break;
        jumps.push(ancestor);
      }
      lineage.set(id,{depth:parent?parent.depth+1:0,jumps});
      for(const next of successors.get(id)??[]){
        const remaining=degree.get(next)-1;degree.set(next,remaining);
        if(!remaining)queue.push(next);
      }
    }
    // Nodes depending on cycles have no topological order and remain unresolved.
    return resolved;
  }
  function networkPredecessor(id){
    const choices=networkBefore.get(id);
    if(!choices)return undefined;
    if(choices.size===1)return choices.values().next().value;
    reducedNetwork??=reduceNetwork();
    return reducedNetwork.get(id)??ambiguous;
  }
  function predecessor(id){
    if(networkBefore.has(id))return networkPredecessor(id);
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
  function recoverPartial(next,nextIds){
    const withPrefix=recoverPrefix(next,nextIds);
    const result=withPrefix.slice(0,withPrefix.length-next.length);
    const used=new Set([...nextIds,...result.map(id=>byId.get(id))]);
    result.push(next[0]);
    for(let i=1;i<next.length;i++){
      const left=nextIds[i-1],gap=[],seen=new Set();
      let previous=networkPredecessor(nextIds[i]);
      // The latest partial path supplies both anchors. Insert only a unique
      // network-proven chain reaching its left anchor; stream edges alone
      // cannot establish missing events between network observations.
      while(previous!==left&&previous!=null&&previous!==ambiguous&&!used.has(previous)&&!seen.has(previous)){
        const entity=networkVersions.get(previous);
        if(entity===undefined)break;
        seen.add(previous);gap.push(entity);previous=networkPredecessor(previous);
      }
      if(previous===left){
        for(let j=gap.length-1;j>=0;j--){result.push(gap[j]);used.add(byId.get(gap[j]));}
      }
      result.push(next[i]);
    }
    return result;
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
    if(['observed-network','observed-stream'].includes(snapshot.capture.method))nativeDigests.add(digest);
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
      if(i)rememberNetwork(nextIds[i],nextIds[i-1]);
    }
    if(complete)rememberNetwork(nextIds[0],null);
    else {
      const parent=snapshot.messages[snapshot.activePath[0]].parentProviderId;
      if(parent!=null)remember(parentBefore,nextIds[0],parent);
    }
    // Reconstruct ancestry from ALL observed active paths, not merely the
    // immediately preceding projection. Latest GET remains the suffix authority.
    const selected=complete?next:recoverPartial(next,nextIds);
    active=retainStreamSuffix(active,selected);
    for(const id of selected)if(networkVersions.get(byId.get(id))===id)streamOwned.delete(byId.get(id));
  }
  return {append,nativeDigests:()=>new Set(nativeDigests),value:()=>({source,title,entities:[...entities.values()],paths,active,
    coverage:'derived; original observation boundaries retained'})};
}
