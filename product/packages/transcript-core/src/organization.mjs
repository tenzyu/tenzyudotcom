// Group paths are slash-delimited; names and tags retain their original case.
export function groupPath(value){return value.split('/').map(s=>s.trim()).filter(Boolean).join('/');}
export function groupAncestors(value){
  const parts=groupPath(value).split('/').filter(Boolean);
  return parts.map((_,i)=>parts.slice(0,i+1).join('/'));
}
export function groupMatches(value,filter){
  const path=groupPath(value??'');
  if(!filter)return true;
  if(filter==='ungrouped')return !path;
  const selected=filter.slice(6);
  return filter.startsWith('group:')&&(path===selected||path.startsWith(selected+'/'));
}
export function groupTree(items,labelFor){
  const root={path:'',name:'',items:[],children:new Map(),count:0};
  for(const item of items){
    const parts=groupPath(labelFor(item)??'').split('/').filter(Boolean);
    let node=root;node.count++;
    for(const name of parts){
      if(!node.children.has(name))node.children.set(name,{name,path:node.path?node.path+'/'+name:name,items:[],children:new Map(),count:0});
      node=node.children.get(name);node.count++;
    }
    node.items.push(item);
  }
  function sorted(node){return {...node,children:[...node.children.values()].sort((a,b)=>a.name.localeCompare(b.name)).map(sorted)};}
  return sorted(root);
}
export function tagCompletions(value,tags){
  const pieces=value.split(','),prefix=pieces.slice(0,-1).map(t=>t.trim()).filter(Boolean),query=pieces.at(-1).trim().toLocaleLowerCase();
  const used=new Set(prefix);
  return tags.filter(t=>!used.has(t)&&t.toLocaleLowerCase().includes(query)).slice(0,8).map(tag=>({tag,value:[...prefix,tag].join(', ')+', '}));
}
