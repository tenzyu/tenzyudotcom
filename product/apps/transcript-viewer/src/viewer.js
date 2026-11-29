const list=document.querySelector('#list'),detail=document.querySelector('#detail');
const search=document.querySelector('#search'),status=document.querySelector('#status');
let active=null,listSignature='',generation=0,refreshTimer;
const element=(tag,text)=>{const e=document.createElement(tag);e.textContent=text;return e;};
async function json(url){
  const res=await fetch(url,{cache:'no-store'});
  if(!res.ok)throw new Error('Request failed: '+res.status);
  return res.json();
}
function renderPath(s,path){
  const fragment=document.createDocumentFragment();
  for(const id of path){
    const m=s.messages[id],section=element('section','');
    section.append(element('strong',m.role),element('small',m.createdAt??'Unknown message time'));
    for(const p of m.parts)section.append(element('pre',p.availability==='inline'?p.text:'['+p.kind+': '+p.text+']'));
    fragment.append(section);
  }
  return fragment;
}
async function select(digest){
  active=digest;
  try{
    const s=await json('/api/snapshot?id='+digest);
    if(active!==digest)return;
    detail.replaceChildren(element('h2',s.title),element('small','Active path: '+s.coverage.activePath+'; revisions: '+s.coverage.revisions+'; assets: '+s.coverage.assets+'; freshness: '+s.capture.freshness));
    const paths=element('div',''),body=element('div','');
    function add(label,path){
      const button=element('button',label);button.type='button';
      button.onclick=()=>body.replaceChildren(renderPath(s,path));paths.append(button);
    }
    add('Active path',s.activePath);
    for(const r of s.revisions){
      paths.append(element('small','Revision '+r.anchorMessageId+' ('+r.coverage+')'));
      r.paths.forEach((path,i)=>add('Observed version '+(i+1),path));
    }
    detail.append(paths,body);body.append(renderPath(s,s.activePath));
  }catch(error){if(active===digest)detail.textContent=error.message;}
}
async function refresh(){
  const request=++generation;
  try{
    const data=await json('/api/list?q='+encodeURIComponent(search.value));
    if(request!==generation)return;
    status.textContent=data.groups.length+' conversations; '+data.invalidFiles+' unreadable files';
    const signature=JSON.stringify(data.groups);
    if(signature===listSignature)return;
    listSignature=signature;list.replaceChildren();
    for(const group of data.groups){
      list.append(element('h3',group.snapshots[0].title||'Untitled'));
      for(const s of group.snapshots){
        const button=element('button',s.sortTime+' ('+s.sortSource+')');
        button.type='button';button.onclick=()=>select(s.digest);list.append(button);
      }
    }
  }catch(error){if(request===generation)status.textContent=error.message;}
}
async function poll(){await refresh();refreshTimer=setTimeout(poll,2000);}
search.addEventListener('input',()=>{clearTimeout(refreshTimer);refreshTimer=setTimeout(poll,300);});
await poll();
