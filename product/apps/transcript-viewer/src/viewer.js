import {renderMarkdown} from './markdown.mjs';
const $=id=>document.getElementById(id);
const list=$('list'),detail=$('detail'),search=$('search'),status=$('status'),inspector=$('inspector');
const element=(tag,text)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e;};
const button=(label,action)=>{const e=element('button',label);e.type='button';e.onclick=action;return e;};
let groups=[],signature='',selected=null,selection=0,request=0,searchTimer,model=null,view=null;
const key=g=>JSON.stringify(g.source);
async function response(url){
  const r=await fetch(url,{cache:'no-store'});if(!r.ok)throw new Error('Request failed: '+r.status);return r;
}
const json=async url=>(await response(url)).json();
function inspect(title,data){$('inspector-title').textContent=title;$('raw').textContent=typeof data==='string'?data:JSON.stringify(data,null,2);if(!inspector.open)inspector.showModal();}
$('close').onclick=()=>inspector.close();
$('copy').onclick=async()=>{try{await navigator.clipboard.writeText($('raw').textContent);}catch{$('raw').focus();}};
async function raw(digest,download=false){
  try{
    const r=await response('/api/archive?id='+digest);
    if(!download)return inspect('Original archive',await r.text());
    const url=URL.createObjectURL(await r.blob()),a=element('a');a.href=url;a.download=digest+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
  }catch(e){status.textContent=e.message;}
}
const kind=m=>m.parts.some(p=>p.kind==='tool-call'||p.kind==='tool-result')?'tools':m.parts.some(p=>p.kind==='commentary')?'activity':'messages';
function part(p,entry,index){
  if(p.kind==='markdown'||p.kind==='writing-block'||p.kind==='commentary'){
    const box=element('div');box.className='markdown';
    try{box.append(renderMarkdown(document,p.text));}catch{box.append(element('pre',p.text));}
    return box;
  }
  if(p.kind==='tool-call'||p.kind==='tool-result'||p.kind==='file'){
    try{
      const x=JSON.parse(p.text);
      const box=element('div');
      if(p.kind==='file'){
        const source=entry.observations.at(-1);
        box.append(element('strong',x.name??'Attachment'),element('small',[x.mime,x.size==null?null:x.size+' bytes','Observed reference'].filter(Boolean).join(' · ')),
          button('Metadata',()=>inspect('Attachment',{...x,source,partIndex:index})),
          button('Download archived file',async()=>{
            try{
              const r=await response('/api/attachment?id='+source.digest+'&message='+source.messageId+'&part='+index);
              const url=URL.createObjectURL(await r.blob()),a=element('a');a.href=url;a.download=x.name??'attachment';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
            }catch{status.textContent='Attachment bytes not archived or unavailable. Inspect metadata to associate a local file.';}
          }));
      }
      else{box.append(element('small',[p.kind,x.tool,x.contentType,p.availability,x.omitted?'Some content unavailable':null].filter(Boolean).join(' · ')),element('pre',x.text||'Output unavailable'));}
      return box;
    }catch{}
  }
  return element('pre',p.availability==='inline'?p.text:'['+p.kind+' · '+p.availability+'] '+p.text);
}
function renderList(){
  list.replaceChildren();
  for(const g of groups){const b=button((g.snapshots[0].title||'Untitled')+' · '+g.snapshots.length,()=>select(g));b.className=key(g)===selected?'selected':'';list.append(b);}
}
function render(){
  if(!model||!view)return;
  const {data,group}=model,lookup=new Map(data.entities.map(e=>[e.id,e]));
  const active=view.path==='merged'?data.active:data.paths[view.path]?.ids??data.active;
  const q=view.query.toLowerCase().trim();
  const all=active.map(id=>lookup.get(id)).filter(Boolean);
  const filtered=all.filter(e=>(view.filter==='all'||kind(e.message)===view.filter||view.filter==='files'&&e.message.parts.some(p=>p.kind==='file'))&&(!q||JSON.stringify(e.message).toLowerCase().includes(q)));
  const timeline=$('timeline');
  timeline.replaceChildren();
  for(const e of filtered.slice(0,view.limit)){
    const m=e.message,section=element('section');section.dataset.event=e.id;
    const head=element('div');head.className='event-head';
    head.append(element('strong',m.role),element('small',m.createdAt??'Unknown time'),button('JSON',()=>inspect('Observed message',e)));
    const body=element('div');
    m.parts.forEach((p,i)=>body.append(part(p,e,i)));
    if(kind(m)==='messages')section.append(head,body);
    else {const d=element('details');d.open=view.expanded;d.append(element('summary',m.parts[0]?.kind+' · '+(m.parts[0]?.text??'').slice(0,120)),head,body);section.append(d);}
    timeline.append(section);
  }
  $('shown').textContent=Math.min(filtered.length,view.limit)+' shown / '+filtered.length+' matching / '+all.length+' events · source order';
  $('more').hidden=filtered.length<=view.limit;
  $('expand').textContent=view.expanded?'Collapse activity':'Expand activity';
  $('coverage').textContent=view.path==='merged'?'Derived merged view; coverage is not guaranteed. Original paths remain available.':('Original observed path · '+(group.snapshots.find(s=>s.digest===data.paths[view.path]?.digest)?.coverage.activePath??'unknown'));
}
function mount(){
  const {data,group}=model;detail.replaceChildren(element('h2',data.title||'Untitled'));
  const latest=group.snapshots[0];
  detail.append(element('small','Observed versions: '+group.snapshots.length+' · latest coverage: '+JSON.stringify(latest.coverage)));
  const coverage=element('p');coverage.id='coverage';
  const controls=element('div');controls.className='controls';
  const paths=element('select');paths.setAttribute('aria-label','Conversation path');
  function option(value,label){const o=element('option',label);o.value=value;paths.append(o);}
  if(data.coverage)option('merged','Merged conversation');
  data.paths.forEach((p,i)=>option(String(i),p.label+' · '+p.exportedAt+' · '+p.digest.slice(0,8)));
  paths.value=String(view.path);
  paths.onchange=()=>{view.path=paths.value;view.limit=100;render();};
  const filter=element('select');filter.setAttribute('aria-label','Event type');
  for(const [value,label] of [['all','All'],['messages','Messages'],['tools','Tools'],['activity','Activity'],['files','Attachments']]){const o=element('option',label);o.value=value;filter.append(o);}
  filter.value=view.filter;filter.onchange=()=>{view.filter=filter.value;view.limit=100;render();};
  const local=element('input');local.type='search';local.placeholder='Search current path';local.value=view.query;local.oninput=()=>{view.query=local.value;view.limit=100;render();};
  const expand=button('Expand activity',()=>{view.expanded=!view.expanded;render();});expand.id='expand';
  const digest=()=>view.path==='merged'?latest.digest:data.paths[view.path].digest;
  controls.append(paths,filter,local,expand,button('Archive JSON',()=>raw(digest())),button('Download original',()=>raw(digest(),true)));
  const shown=element('p');shown.id='shown';const timeline=element('div');timeline.id='timeline';
  const more=button('Show next 100',()=>{view.limit+=100;render();});more.id='more';
  detail.append(controls,coverage,shown,timeline,more);render();
}
async function selectOriginal(group,digest){
  const token=++selection;
  try{
    const s=await json('/api/archive?id='+digest);
    if(token!==selection)return;
    const entities=Object.entries(s.messages).map(([id,message])=>({id,message,observations:[{digest,messageId:id}]}));
    const paths=[{digest,label:'Active path',ids:s.activePath,exportedAt:s.exportedAt},
      ...s.revisions.flatMap(r=>r.paths.map((ids,i)=>({digest,label:'Revision '+r.anchorMessageId+' / '+(i+1),ids,exportedAt:s.exportedAt})))];
    model={data:{title:s.title,entities,paths,active:s.activePath},group};
    view={path:'0',query:'',filter:'all',limit:100,expanded:false};mount();
  }catch(e){if(token===selection)detail.textContent=e.message;}
}
async function select(group,refresh=false){
  const token=++selection,groupKey=key(group);selected=groupKey;renderList();
  if(!refresh){view={path:'merged',query:'',filter:'all',limit:100,expanded:false};detail.textContent='Loading conversation…';}
  try{
    const source=group.source,data=await json('/api/conversation?provider='+encodeURIComponent(source.provider)+'&id='+encodeURIComponent(source.conversationId));
    if(token!==selection)return;
    if(refresh&&model&&view.path!=='merged'){
      const old=model.data.paths[view.path];const i=data.paths.findIndex(p=>p.digest===old?.digest&&p.label===old?.label);
      view.path=i<0?'merged':String(i);
    }
    model={data,group};mount();
  }catch(e){if(token===selection){
    detail.replaceChildren(element('p',e.message));
    for(const s of group.snapshots)detail.append(button('Open original '+s.exportedAt,()=>selectOriginal(group,s.digest)));
  }}
}
async function refresh(){
  const token=++request;
  try{
    const data=await json('/api/list?q='+encodeURIComponent(search.value));
    if(token!==request)return;
    status.textContent=data.groups.length+' conversations; '+data.invalidFiles+' unreadable files';
    const next=JSON.stringify(data.groups);if(next===signature)return;
    signature=next;groups=data.groups;renderList();
    const group=groups.find(g=>key(g)===selected);
    if(group&&model&&JSON.stringify(group.snapshots)!==JSON.stringify(model.group.snapshots))await select(group,true);
    else if(!selected&&groups.length)await select(groups[0]);
  }catch(e){if(token===request)status.textContent=e.message;}
}
async function poll(){await refresh();setTimeout(poll,2000);}
search.oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(refresh,300);};
await poll();
