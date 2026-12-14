import React,{useState,useEffect,useLayoutEffect,useMemo,useRef,memo} from 'react';
import {createRoot} from 'react-dom/client';
import {Button} from '@tenzyu/ui/button';
import {Input} from '@tenzyu/ui/input';
import {NativeSelect,NativeSelectOption} from '@tenzyu/ui/native-select';
import {Collapsible,CollapsibleTrigger,CollapsibleContent} from '@tenzyu/ui/collapsible';
import {Popover,PopoverTrigger,PopoverContent,PopoverTitle} from '@tenzyu/ui/popover';
import {Archive,Search,ChevronDown,ChevronRight,PanelLeft,FileText,Download,Copy,Check,Code2,Braces,Paperclip,ExternalLink,ArrowDown,Activity,Clock,Upload,X,MessageSquare,AlertCircle,Star,Folder} from 'lucide-react';
import {renderMarkdown} from './markdown.mjs';
import {renderPresentation} from './presentation-artifact.mjs';
import {renderedExcerptPresentation} from '../../../packages/transcript-core/src/rendered-surface.mjs';
import {evidenceForTimeline,normalizeEvidence} from '../../../packages/transcript-core/src/rendered-evidence.mjs';
import {acquisitionFinding} from '../../../packages/transcript-core/src/acquisition-status.mjs';
import {artifactBlocks} from '../../../packages/transcript-core/src/rich-source.mjs';
import {groupAncestors,groupMatches,groupTree,tagCompletions} from '../../../packages/transcript-core/src/organization.mjs';
import {reconcileLive} from './live-projection.mjs';
import {eventKind,partData,toolLabel,timelineRows,activitySummary} from './timeline.mjs';

const key=g=>JSON.stringify(g.source);
const date=t=>t?new Date(t).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'Unknown time';
const api=async(url,options)=>{const res=await fetch(url,{cache:'no-store',...options});if(!res.ok)throw Error((await res.text()).slice(0,180)||'HTTP '+res.status);return res;};
const json=async(url,options)=>(await api(url,options)).json();
const convURL=(g,mergedExport=false)=>'/api/conversation'+(mergedExport?'/export':'')+'?'+new URLSearchParams({provider:g.source.provider,id:g.source.conversationId});
const post=(url,value)=>json(url,{method:'POST',headers:{'Content-Type':'application/json','X-Transcript-Operation':'1'},body:JSON.stringify(value)});
const messageURL=entry=>{const o=entry.observations.at(-1);return '/api/message?'+new URLSearchParams({id:o.digest,message:o.messageId});};
const archiveURL=d=>'/api/archive?id='+encodeURIComponent(d);
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const originalURL=(source,messageId)=>source?.provider==='chatgpt'&&uuid.test(source.conversationId)?'https://chatgpt.com/c/'+source.conversationId+(uuid.test(messageId??'')?'#transcript-message='+messageId:''):null;
const pathKey=p=>JSON.stringify([p.digest,p.label]);
function download(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);}
function IconButton({icon:Icon,label,children,...props}){return <Button variant="ghost" size="icon-xs" type="button" className="action" title={label} aria-label={label} {...props}><Icon size={14}/>{children}</Button>}
function useDebounce(value){const [result,set]=useState(value);useEffect(()=>{const t=setTimeout(()=>set(value),250);return()=>clearTimeout(t)},[value]);return result;}
const Markdown=memo(function Markdown({text,entry,index,source}){
  const host=useRef(null),[saved,setSaved]=useState(null);
  const sourceURL=originalURL(source,entry?.message.providerId);
  const observed=entry?.observations.at(-1),eligible=useMemo(()=>artifactBlocks(text).length>0,[text]);
  const endpoint=eligible&&observed?'/api/presentation?'+new URLSearchParams({id:observed.digest,message:observed.messageId,part:String(index)}):null;
  useEffect(()=>{
    if(!endpoint)return;let active=true,sequence=0;
    const refresh=()=>{const next=++sequence;void json(endpoint).then(rows=>{if(active&&next===sequence)setSaved({endpoint,rows});},()=>{});};
    refresh();window.addEventListener('transcript-archive-changed',refresh);
    return()=>{active=false;window.removeEventListener('transcript-archive-changed',refresh);};
  },[endpoint]);
  useLayoutEffect(()=>{try{host.current.replaceChildren(renderMarkdown(document,text,new Map(saved?.endpoint===endpoint?saved.rows.map(r=>[r.block,r.artifact]):[]),sourceURL));}catch{host.current.textContent=text;}},[text,endpoint,saved,sourceURL]);
  return <div className="markdown" ref={host}/>;
});
const RenderedContent=memo(function RenderedContent({text,presentation}){
  const host=useRef(null);
  useLayoutEffect(()=>{
    const element=host.current;
    element.classList.remove('structured-rendered','unbound-text');
    try{
      if(presentation){
        element.replaceChildren(renderPresentation(document,presentation,{bare:true}));
        element.classList.add('structured-rendered');return;
      }
    }catch{}
    element.textContent=text;element.classList.add('unbound-text');
  },[text,presentation]);
  return <div className="markdown" ref={host}/>;
});
function ArchiveCompleteness({report,frame,inspect}){
  if(!report&&!frame?.acquisition&&!frame?.renderedAdmission)return null;
  const turns=report?.turns,rendered=report?.rendered,admission=frame?.renderedAdmission;
  const receipt=admission?.status==='persisted'?'Current rendered observation saved':
    admission?.status==='rejected'?'Current rendered observation NOT saved: '+admission.reason:
    admission?.status==='not-observed'?'No rendered text in current frame':frame?'Current durability unverified':null;
  const coverage=report?.status==='observed-path'?'Observed provider path; freshness unverified':
    report?.status==='partial'?'Partial archive':report?.status==='no-evidence'?'No durable evidence':'Coverage unverified';
  return <section className="archive-completeness notice" aria-label="Archive completeness">
    {report&&<div><strong>{coverage}</strong> · {turns.providerBacked} provider-backed replies{turns.identifiedOther>0?' · '+turns.identifiedOther+' identified (native source unverified)':''} · {turns.recovered} recovered · {turns.withoutObservedReply} prompts without an observed reply</div>}
    {report&&<div>{rendered.structured} structured / {rendered.textOnly} text-only raw observations{!turns.known&&rendered.observations>0?' · message alignment unknown':''}{turns.textOnlyRecovered>0?' · '+turns.textOnlyRecovered+' recovered replies lack structure':''}{turns.multipleVersions>0?' · '+turns.multipleVersions+' turns have multiple versions':''}</div>}
    {receipt&&<div>{receipt}</div>}{frame?.acquisition&&<div>{acquisitionFinding(frame.acquisition)}</div>}
    <button className="quiet" onClick={()=>inspect('Archive completeness and current acquisition evidence',{durable:report??null,currentBrowser:frame?.acquisition??null,renderedAdmission:admission??null})}>Inspect coverage evidence</button>
  </section>;
}
function RecoveredResponse({row,extension}){
  const content=extension??row,variants=row.variantCount??1;
  return <section className="message unbound-tail"><div className="message-meta"><span className="speaker">{variants>1?'Possible rendered response':'Rendered response'}</span><small>Saved evidence · identity unverified · {content.presentation?'observed structure':'text only'}{row.boundary==='tail-end-unverified'?' · end unverified':''}{variants>1?' · '+variants+' observed versions':''}</small></div>
    <RenderedContent text={content.text} presentation={content.presentation}/>
    {variants>1&&<details className="recovery-variants"><summary>Other observed versions ({variants-1})</summary>{row.alternatives.map(alternative=><section className="recovery-variant" key={alternative.sourceObservation}><small>{date(alternative.observedAt)} · {alternative.presentation?'observed structure':'text only'} · unverified</small><RenderedContent text={alternative.text} presentation={alternative.presentation}/></section>)}{variants>row.alternatives.length+1&&<p className="notice">Additional versions are available in the raw observation inspector.</p>}</details>}
  </section>;
}
function CopyAction({text,label='Copy',...props}){
  const [status,setStatus]=useState(''),timer=useRef(null);
  useEffect(()=>()=>clearTimeout(timer.current),[]);
  async function copy(){clearTimeout(timer.current);try{await navigator.clipboard.writeText(text);setStatus('Copied');}catch{setStatus('Copy failed; select and copy the text');}timer.current=setTimeout(()=>setStatus(''),2000);}
  return <><IconButton {...props} icon={status==='Copied'?Check:Copy} label={label} title={status||label} onClick={copy}/><span className={status&&status!=='Copied'?'copy-error':'sr-only'} role="status">{status}</span></>;
}
function Payload({text,language='Output'}){return <section className="payload-panel"><div className="content-panel-head"><span>{language}</span><CopyAction text={text} label={'Copy '+language.toLowerCase()}/></div><pre className="payload" tabIndex={0}>{text||'No content was captured.'}</pre></section>}
function Pretty({text,language}){let value=text;try{value=JSON.stringify(JSON.parse(text),null,2)}catch{}return <Payload text={value} language={language}/>}
function Attachment({part,entry,index,source,inspect}){
  const data=partData(part),observed=entry.observations.at(-1),file=useRef(null);
  const [status,setStatus]=useState(''),[busy,setBusy]=useState(false),[candidates,setCandidates]=useState(null),[archived,setArchived]=useState(null),[statusError,setStatusError]=useState(false);
  const url=observed?'/api/attachment?'+new URLSearchParams({id:observed.digest,message:observed.messageId,part:String(index)}):null;
  const canAttach=!!(url&&data&&part.availability==='reference-only'&&typeof data.id==='string'&&/^file[-_][A-Za-z0-9_-]{1,128}$/.test(data.id)&&typeof data.name==='string'&&!!data.name);
  useEffect(()=>{
    if(!canAttach)return;
    let live=true;
    const refresh=()=>{void json(url.replace('/api/attachment','/api/attachment-status')).then(result=>{if(live){setArchived(result.archived);setStatusError(false);}},()=>{if(live){setArchived(null);setStatusError(true);}});};
    refresh();window.addEventListener('transcript-archive-changed',refresh);
    return()=>{live=false;window.removeEventListener('transcript-archive-changed',refresh);};
  },[url,canAttach]);
  if(!data||!observed)return <div className="missing"><Paperclip size={15}/>{part.text||'Attachment unavailable'}</div>;
  async function retrieve(){setBusy(true);setStatus('');try{download(await (await api(url)).blob(),data.name||'attachment');setStatus('Download requested.');}catch(e){setStatus('Download failed: '+e.message);}finally{setBusy(false)}}
  async function findDownload(){setBusy(true);setStatus('');try{const rows=await json(url.replace('/api/attachment','/api/download-candidates'));setCandidates(rows);if(!rows.length)setStatus('No matching download found. Open in ChatGPT or select a local file.');}catch(e){setStatus(e.message)}finally{setBusy(false)}}
  async function moveDownload(candidate){setBusy(true);setStatus('');try{const result=await post(url.replace('/api/attachment','/api/adopt-attachment'),candidate);setCandidates(null);setArchived(true);setStatus(result.moved?'Archived. Original download moved into the archive.':'Archived, but the Downloads copy was retained because removal was unsafe or failed.');}catch(e){setStatus(e.message)}finally{setBusy(false)}}
  async function attach(e){const selected=e.target.files?.[0];e.target.value='';if(!selected)return;setBusy(true);setStatus('');try{
    if(selected.size>64*1024*1024)throw Error('File exceeds the 64 MiB archive limit.');
    if(data.size!=null&&selected.size!==data.size)throw Error('Size differs from the observed file.');
    await api(url,{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Transcript-Attachment':'1'},body:selected});setArchived(true);setStatus('Archived. Available for download.');
  }catch(e){setStatus(e.message)}finally{setBusy(false)}}
  return <div className="attachment"><div className="file-icon"><FileText size={21}/></div><div className="file-info"><strong title={data.name||'Attachment'}>{data.name||'Attachment'}</strong><small>{[data.mime,data.size==null?null:new Intl.NumberFormat(undefined,{style:'unit',unit:'byte',notation:'compact'}).format(data.size),!canAttach?'Reference only':statusError?'Status unavailable':archived===true?'Archived':archived===false?'On demand':'Checking…'].filter(Boolean).join(' · ')}</small></div><div className="file-actions">
  {canAttach&&<>{archived===true?<><a className="action" href={url+'&view=1'} target="_blank" rel="noreferrer" title="Open archived file without saving a copy">Open local</a><IconButton icon={Download} label="Download archived file" disabled={busy} onClick={retrieve}/></>:<button className="action" disabled={busy} onClick={findDownload}>Find download</button>}<IconButton icon={Upload} label="Attach local file" disabled={busy} onClick={()=>file.current.click()}/><input ref={file} type="file" hidden onChange={attach}/></>}
  {originalURL(source)&&<a className="action" href={originalURL(source,entry.message.providerId)} target="_blank" rel="noreferrer" title="Open source message in ChatGPT" aria-label="Open original conversation"><ExternalLink size={15}/><span>ChatGPT</span></a>}
  <IconButton icon={Braces} label="Attachment metadata" onClick={()=>inspect('Attachment',{...data,source:observed,partIndex:index})}/></div>{status&&<p role="status" className="file-status">{status}</p>}{candidates?.length>0&&<div className="download-candidates"><p>Choose the matching download to move it into the archive.</p>{candidates.map(candidate=><div key={candidate.name}><span>{candidate.name} · {date(candidate.modifiedAt)}</span><button className="quiet" disabled={busy} onClick={()=>moveDownload(candidate)}>Move into archive</button></div>)}<button className="action" onClick={()=>setCandidates(null)}>Cancel</button></div>}</div>;
}
function Parts({entry,source,inspect}){
  return entry.message.parts.map((p,i)=>{
    if(p.kind==='file')return <Attachment key={i} part={p} entry={entry} index={i} source={source} inspect={inspect}/>;
    if(['markdown','commentary','writing-block'].includes(p.kind))return <Markdown key={i} text={p.text} entry={entry} index={i} source={source}/>;
    if(p.kind==='tool-call'||p.kind==='tool-result'){const data=partData(p);return <div className="tool-payload" key={i}><Pretty language={(p.kind==='tool-call'?'Input':'Output')+(data?.omitted?' · Partial or omitted':'')+(p.availability!=='inline'?' · '+p.availability:'')} text={typeof data?.text==='string'?data.text:p.text}/></div>;}
    if(p.kind==='code')return <Payload key={i} text={p.text} language={p.language||'Code'}/>;
    return <div className="missing" key={i}><AlertCircle size={14}/>{p.kind} · {p.availability} · {p.text}</div>;
  });
}
function Message({entry,source,inspect}){
  const m=entry.message,user=m.role==='user';
  return <section className={'message '+(user?'user':'assistant')} data-event={entry.id}>
    <div className="message-meta"><span className="speaker">{user?'You':'Assistant'}</span>{entry.provisional?<small>Live · not archived</small>:<time title={m.createdAt||''}>{date(m.createdAt)}</time>}</div>
    <div className="message-body"><Parts entry={entry} source={source} inspect={inspect}/></div>
    <div className="message-actions"><CopyAction label="Copy message" text={m.parts.filter(p=>['markdown','commentary','writing-block','code'].includes(p.kind)).map(p=>p.text).join('\n\n')} disabled={!m.parts.some(p=>['markdown','commentary','writing-block','code'].includes(p.kind)&&p.text)}/><IconButton icon={Braces} label="Message JSON" onClick={()=>inspect('Observed message',entry)}/></div>
  </section>;
}
function ToolEntry({entry,source,inspect,expanded}){
  const [open,setOpen]=useState(expanded),[loaded,setLoaded]=useState(null),[error,setError]=useState(''),[retry,setRetry]=useState(0);
  useEffect(()=>setOpen(expanded),[expanded]);
  const lazy=entry.message.parts.some(p=>p.lazy);
  useEffect(()=>{if(!open||!lazy||loaded)return;let live=true;
    setError('');json(messageURL(entry)).then(message=>{if(live){setLoaded(message);setError('');}},e=>{if(live)setError(e.message)});
    return()=>{live=false};
  },[open,lazy,loaded,entry,retry]);
  const p=entry.message.parts.find(p=>p.kind==='tool-call'||p.kind==='tool-result'),data=p&&partData(p);
  return <div className="tool-entry"><Button variant="ghost" size="xs" className="tool-toggle" type="button" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?<ChevronDown size={14}/>:<ChevronRight size={14}/>}<Code2 size={15}/><span className="tool-name">{p?toolLabel(p):'Tool event'}</span><span className="tool-type">{p?.kind==='tool-call'?'Input':'Result'}</span>{(data?.omitted||p?.availability!=='inline')&&<span className="warning">Partial</span>}<time>{date(entry.message.createdAt)}</time></Button>
  {open&&<div className="tool-detail">{lazy&&!loaded?<div role="status">{error?<>{error} <Button variant="outline" size="xs" onClick={()=>setRetry(n=>n+1)}>Retry</Button></>:'Loading tool payload…'}</div>:<><Parts entry={loaded?{...entry,message:loaded}:entry} source={source} inspect={inspect}/><IconButton icon={Braces} label="Tool event JSON" onClick={()=>inspect('Tool event',loaded?{...entry,message:loaded}:entry)}>JSON</IconButton></>}</div>}</div>;
}
function WorkGroup({row,source,inspect,expanded}){
  const [open,setOpen]=useState(expanded),[limit,setLimit]=useState(50);
  useEffect(()=>setOpen(expanded),[expanded]);
  const summary=useMemo(()=>activitySummary(row.entries),[row.entries]);
  return <section className="work-group" data-event={row.id}><Button variant="ghost" size="xs" type="button" className="work-toggle" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?<ChevronDown size={16}/>:<ChevronRight size={16}/>}<Code2 size={15} data-event-icon="tools"/><strong>{summary.calls?summary.calls+' tool '+(summary.calls===1?'call':'calls'):'Tool activity'}</strong><span>{summary.results} results{summary.omitted?' · '+summary.omitted+' partial':''}</span><span className="work-names">{summary.tools.slice(0,2).join(', ')}{summary.tools.length>2?' +'+(summary.tools.length-2):''}</span></Button>
  {open&&<div className="work-content">{row.entries.slice(0,limit).map(e=><ToolEntry key={e.key??e.id} entry={e} source={source} inspect={inspect} expanded={expanded}/>)}{row.entries.length>limit&&<button className="quiet" onClick={()=>setLimit(n=>n+50)}>Show more activity</button>}</div>}</section>;
}
function ActivityEntry({entry,source,inspect}){
  const preview=entry.message.parts.filter(p=>['commentary','markdown','writing-block'].includes(p.kind)).map(p=>p.text).join(' ').replace(/\s+/gu,' ').trim()||'Activity';
  return <Collapsible className="narration" defaultOpen={false}>
    <CollapsibleTrigger className="activity-toggle"><ChevronRight className="disclosure-chevron" size={13}/><Activity size={14} data-event-icon="activity"/><span className="activity-preview">{preview}</span></CollapsibleTrigger>
    <CollapsibleContent className="activity-content"><Parts entry={entry} source={source} inspect={inspect}/><IconButton icon={Braces} label="Activity JSON" onClick={()=>inspect('Activity',entry)}/></CollapsibleContent>
  </Collapsible>;
}
function Inspector({value,onClose}){
  const dialog=useRef(null),raw=useRef(null);
  useEffect(()=>{if(value&&!dialog.current.open)dialog.current.showModal();else if(!value&&dialog.current.open)dialog.current.close();},[value]);
  return <dialog ref={dialog} onClose={onClose} className="inspector"><div className="inspector-head"><strong>{value?.title}</strong><CopyAction label="Copy JSON" text={value?.text??''}/><IconButton icon={X} label="Close inspector" onClick={onClose}/></div><pre ref={raw} tabIndex={0}>{value?.text}</pre></dialog>;
}
const emptyOrganization={labels:[],sidebarWidth:258};
function OrganizationEditor({source,label,onSave,groupNames,knownTags}){
  const [group,setGroup]=useState(label?.group??''),[tags,setTags]=useState(label?.tags.join(', ')??''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[tagFocus,setTagFocus]=useState(false),[open,setOpen]=useState(false);
  const suggestions=tagCompletions(tags,knownTags);
  const groups=groupNames.filter(name=>name.toLocaleLowerCase().includes(group.toLocaleLowerCase())&&name!==group).slice(0,100);
  async function save(e){e.preventDefault();setBusy(true);setError('');try{await onSave({kind:'labels',source,group,tags:tags.split(',').map(t=>t.trim()).filter(Boolean)});setOpen(false);}catch(e){setError(e.message)}finally{setBusy(false)}}
  return <Popover open={open} onOpenChange={setOpen}><PopoverTrigger className="organize-trigger" aria-label="Organize conversation" title={label?.group||'Organize conversation'}><Folder size={12}/><span>{label?.group||'Organize'}</span></PopoverTrigger><PopoverContent className="organization" align="start"><PopoverTitle>Organize conversation</PopoverTitle><form onSubmit={save}>
    <label>Group<Input value={group} list="existing-groups" maxLength={100} onChange={e=>setGroup(e.target.value)} placeholder="Project or collection" aria-describedby="group-path-help"/><datalist id="existing-groups">{groups.map(name=><option key={name} value={name}/>)}</datalist><small id="group-path-help">Use / for nested groups</small></label>
    <div className="tag-editor"><label>Tags<Input value={tags} list="existing-tags" maxLength={3000} onFocus={()=>setTagFocus(true)} onBlur={()=>setTagFocus(false)} onChange={e=>setTags(e.target.value)} placeholder="research, active, engineering"/></label><datalist id="existing-tags">{suggestions.map(s=><option key={s.tag} value={s.value}/>)}</datalist>{tagFocus&&suggestions.length>0&&<div className="tag-suggestions">{suggestions.map(s=><button key={s.tag} type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>setTags(s.value)}>{s.tag}</button>)}</div>}</div>
    <Button type="submit" variant="outline" size="xs" className="quiet" disabled={busy}>Save</Button>{error&&<p role="alert">{error}</p>}</form></PopoverContent></Popover>;
}
function ConversationRows({items,labels,selected,choose}){
  return items.map(g=><Button key={key(g)} variant="ghost" size="xs" className={'thread '+(selected===key(g)?'selected':'')} onClick={()=>choose(g)} aria-current={selected===key(g)?'page':undefined}><MessageSquare size={13}/><span><strong>{g.snapshots[0].title||'Untitled'}</strong><small>{date(g.snapshots[0].sortTime)} · {g.snapshots.length} {g.snapshots.length===1?'version':'versions'}</small>{labels.get(key(g))?.tags.length>0&&<small className="thread-tags">{labels.get(key(g)).tags.join(' · ')}</small>}</span>{labels.get(key(g))?.favorite&&<Star className="favorite-mark" size={12} fill="currentColor"/>}</Button>);
}
function GroupBranch({node,...props}){
  return <details className="conversation-group" data-group-path={node.path} open><summary><Folder size={13}/>{node.name||'Ungrouped'} <span>{node.count}</span></summary><div className="group-children">{node.children.map(child=><GroupBranch key={child.path} node={child} {...props}/>)}<ConversationRows items={node.items} {...props}/></div></details>;
}
function App(){
  const [groups,setGroups]=useState([]),[matches,setMatches]=useState(null),[query,setQuery]=useState(''),[selected,setSelected]=useState(null),[indexError,setIndexError]=useState(''),[invalid,setInvalid]=useState(0),[ready,setReady]=useState(false),[sidebar,setSidebar]=useState(true);
  const [organization,setOrganization]=useState(emptyOrganization),[groupFilter,setGroupFilter]=useState(''),[tagFilter,setTagFilter]=useState(''),[sidebarWidth,setSidebarWidth]=useState(258);
  const shell=useRef(null),widthRef=useRef(258),dragging=useRef(false);
  const [model,setModel]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(false),[path,setPath]=useState('merged'),[filter,setFilter]=useState('all'),[find,setFind]=useState(''),[expanded,setExpanded]=useState(false),[limit,setLimit]=useState(60),[inspection,setInspection]=useState(null),[atEnd,setAtEnd]=useState(true);
  const debounced=useDebounce(query),viewport=useRef(null),follow=useRef(true),prepend=useRef(null);
  const group=groups.find(g=>key(g)===selected);
  const [renderedConversations,setRenderedConversations]=useState([]);
  const renderedSource=r=>({provider:'chatgpt',conversationId:r.conversationId});
  const rawOnly=!group&&renderedConversations.find(r=>key({source:renderedSource(r)})===selected);
  const sourceURL=originalURL(group?.source??(rawOnly?renderedSource(rawOnly):null));
  const displayedRendered=renderedConversations.filter(r=>r.title.toLowerCase().includes(query.trim().toLowerCase()));
  const labels=useMemo(()=>new Map(organization.labels.map(label=>[JSON.stringify(label.source),label])),[organization]);
  const groupNames=useMemo(()=>[...new Set(organization.labels.flatMap(l=>groupAncestors(l.group)))].sort((a,b)=>a.localeCompare(b)),[organization]);
  const tags=useMemo(()=>[...new Set(organization.labels.flatMap(l=>l.tags))].sort(),[organization]);
  const organizationWrites=useRef(Promise.resolve());
  function saveOrganization(value){
    const operation=organizationWrites.current.then(async()=>{const next=await post('/api/organization',value);if(value.kind!=='sidebar')setOrganization(next);return next;});
    organizationWrites.current=operation.catch(()=>{});return operation;
  }
  const [favoriteBusy,setFavoriteBusy]=useState(false);
  async function toggleFavorite(){if(!group||favoriteBusy)return;setFavoriteBusy(true);try{await saveOrganization({kind:'favorite',source:group.source,favorite:!labels.get(key(group))?.favorite});}catch(e){setIndexError(e.message);}finally{setFavoriteBusy(false);}}
  function changeWidth(value){const width=Math.max(180,Math.min(650,Math.round(value)));widthRef.current=width;setSidebarWidth(width);}
  function persistWidth(){void saveOrganization({kind:'sidebar',width:widthRef.current}).catch(e=>setIndexError(e.message));}
  useEffect(()=>{let live=true;json('/api/organization').then(next=>{if(live){setOrganization(next);changeWidth(next.sidebarWidth);}},e=>{if(live)setIndexError(e.message)});return()=>{live=false};},[]);
  useLayoutEffect(()=>{shell.current?.style.setProperty('--sidebar-width',sidebarWidth+'px');},[sidebarWidth]);
  const signature=group?JSON.stringify(group.snapshots):'';
  const groupRef=useRef(group);groupRef.current=group;
  const [liveFrames,setLiveFrames]=useState([]),[syncConnected,setSyncConnected]=useState(false),[indexGeneration,setIndexGeneration]=useState(null);
  const modelRef=useRef(model);modelRef.current=model;
  const inspect=(title,data)=>setInspection({title,text:typeof data==='string'?data:JSON.stringify(data,null,2)});
  function choose(g){if(key(g)===selected){if(path!=='merged')setPath('merged');return;}setSelected(key(g));setModel(null);setError('');setLoading(true);setPath('merged');setFilter('all');setFind('');setExpanded(false);setLimit(60);follow.current=true;}
  useEffect(()=>{
    let live=true,generation=null,loadingList=false,wanted=null,retryTimer=null;
    const stream=new EventSource('/api/events');
    async function reconcileList(){
      if(loadingList)return;loadingList=true;
      try{
        while(live&&wanted!==generation){
          const target=wanted;
          const d=await json('/api/list'+(generation===null?'':'?since='+encodeURIComponent(generation)));
          if(!live)return;
          const changed=generation!==d.generation;generation=d.generation;if(changed){setIndexGeneration(generation);window.dispatchEvent(new Event('transcript-archive-changed'));}
          if(!d.unchanged){setGroups(old=>JSON.stringify(old)===JSON.stringify(d.groups)?old:d.groups);setRenderedConversations(d.renderedConversations??[]);setInvalid(d.invalidFiles);setReady(true);setIndexError('');setSelected(old=>old??(d.groups[0]?key(d.groups[0]):d.renderedConversations?.[0]?key({source:renderedSource(d.renderedConversations[0])}):null));}
          if(wanted===target)wanted=generation;
        }
      }catch(e){if(live){setIndexError(e.message);clearTimeout(retryTimer);retryTimer=setTimeout(()=>{void reconcileList();},1000);}}
      finally{loadingList=false;}
    }
    stream.onopen=()=>{if(live)setSyncConnected(true);};
    stream.onmessage=event=>{if(!live)return;const state=JSON.parse(event.data);setLiveFrames(old=>JSON.stringify(old)===JSON.stringify(state.frames)?old:state.frames);wanted=state.generation;void reconcileList();};
    stream.onerror=()=>{if(live)setSyncConnected(false);};
    return()=>{live=false;clearTimeout(retryTimer);stream.close();};
  },[]);
  useEffect(()=>{
    let live=true;
    if(!debounced.trim()){setMatches(null);return;}
    json('/api/list?q='+encodeURIComponent(debounced)).then(d=>{if(live)setMatches(new Set(d.groups.map(key)));},e=>{if(live)setIndexError(e.message)});
    return()=>{live=false};
  },[debounced,groups,indexGeneration]);
  useEffect(()=>{
    if(!selected||!signature)return;
    let live=true;const g=groupRef.current;
    if(!modelRef.current||modelRef.current.key!==selected){setLoading(true);follow.current=true;}
    json(convURL(g)).then(data=>{if(live){setModel({key:selected,data});setError('');setLoading(false);setPath(old=>old==='merged'||data.paths.some(p=>pathKey(p)===old)?old:'merged');}},e=>{if(live){setError(e.message);setLoading(false);}});
    return()=>{live=false};
  },[selected,signature]);
  async function openOriginal(digest){
    const g=groupRef.current,identity=selected;try{const s=await json(archiveURL(digest));if(!groupRef.current||key(groupRef.current)!==identity)return;
      const entities=Object.entries(s.messages).map(([id,message])=>({id,message,observations:[{digest,messageId:id}]}));
      const paths=[{digest,label:'Active path',ids:s.activePath,exportedAt:s.exportedAt},...s.revisions.flatMap(r=>r.paths.map((ids,i)=>({digest,label:'Revision '+r.anchorMessageId+' / '+(i+1),ids,exportedAt:s.exportedAt})))];
      setModel({key:identity,data:{title:s.title,source:g.source,entities,paths,active:s.activePath}});setPath(pathKey(paths[0]));setError('');setLimit(60);follow.current=true;
    }catch(e){setError(e.message)}
  }
  const data=model?.key===selected?model.data:null;
  const chosen=data?.paths.find(p=>pathKey(p)===path);
  const entries=useMemo(()=>{if(!data)return [];const lookup=new Map(data.entities.map(e=>[e.id,e]));return (chosen?.ids??data.active).map(id=>lookup.get(id)).filter(Boolean)},[data,chosen]);
  const [threadMatches,setThreadMatches]=useState(null),threadQuery=useDebounce(find.trim());
  useEffect(()=>{let live=true;if(!threadQuery){setThreadMatches(null);return;}
    json('/api/message-search?q='+encodeURIComponent(threadQuery)).then(keys=>{if(live)setThreadMatches({query:threadQuery,keys:new Set(keys)});},e=>{if(live)setIndexError(e.message)});
    return()=>{live=false};
  },[threadQuery,signature,indexGeneration]);
  const liveKey=f=>key({source:{provider:'chatgpt',conversationId:f.conversationId}});
  const liveFrame=liveFrames.find(f=>liveKey(f)===selected);
  useEffect(()=>{if(ready&&!selected)setSelected(groups[0]?key(groups[0]):liveFrames[0]?liveKey(liveFrames[0]):null);},[ready,selected,groups,liveFrames]);
  const liveProjection=useMemo(()=>reconcileLive(entries,liveFrame,{known:data?.entities??entries,allow:path==='merged'&&(!group||!!data)&&!error}),[entries,liveFrame,data,path,group,error]);
  const [renderedEvidence,setRenderedEvidence]=useState(null);
  const evidenceScope=group?.source.provider==='chatgpt'?group.source.conversationId:rawOnly?.conversationId??liveFrame?.conversationId;
  useEffect(()=>{
    if(!evidenceScope)return;let active=true;
    json('/api/rendered-recovery?id='+encodeURIComponent(evidenceScope)).then(recovery=>{if(active)setRenderedEvidence({scope:evidenceScope,...recovery});},e=>{if(active)setRenderedEvidence({scope:evidenceScope,error:e.message,legacy:[],excerpts:[],count:0});});
    return()=>{active=false;};
  },[evidenceScope,indexGeneration]);
  const recovery=renderedEvidence?.scope===evidenceScope?renderedEvidence:null;
  const evidence=useMemo(()=>recovery?[...recovery.legacy,...recovery.excerpts]:[],[recovery]);
  async function inspectRendered(){
    if(!evidenceScope)return;
    try{inspect('Saved rendered observations · identity unverified',await json('/api/rendered-observations?id='+encodeURIComponent(evidenceScope)));}
    catch(e){inspect('Rendered observations unavailable',e.message);}
  }
  const alignedEvidence=useMemo(()=>path==='merged'?evidenceForTimeline(liveProjection.entries,evidence):new Map(),[liveProjection.entries,evidence,path]);
  const lastVisible=liveProjection.entries.filter(e=>['user','assistant'].includes(e.message.role)).at(-1);
  const lastEvidence=lastVisible&&alignedEvidence.get(lastVisible.id);
  const liveTail=liveProjection.tail;
  const extendsEvidence=lastEvidence&&liveTail&&normalizeEvidence(liveTail).startsWith(normalizeEvidence(lastEvidence.text));
  const rows=useMemo(()=>timelineRows(liveProjection.entries,{filter,query:find,matches:threadMatches?.query===find.trim()?threadMatches.keys:null}),[liveProjection,filter,find,threadMatches]);
  const identities=useMemo(()=>{const counts=new Map();for(const e of liveProjection.entries){const id=e.message.providerId;counts.set(id,(counts.get(id)??0)+1);}return counts;},[liveProjection.entries]);
  const visible=rows.slice(Math.max(0,rows.length-limit));
  const livePresentation=useMemo(()=>renderedExcerptPresentation(liveFrame?.renderedTail?.presentation,liveTail),[liveFrame,liveTail]);
  const extendDisplayed=!!(extendsEvidence&&(lastEvidence?.variantCount??1)===1&&(livePresentation||!lastEvidence?.presentation));
  const rawPresentation=useMemo(()=>renderedExcerptPresentation(recovery?.latest?.presentation,recovery?.latest?.text),[recovery?.latest]);
  const showTail=!!(liveProjection.tail&&!extendsEvidence&&!find.trim()&&['all','reading'].includes(filter));
  useLayoutEffect(()=>{const el=viewport.current;if(!el)return;if(prepend.current!=null){el.scrollTop=el.scrollHeight-prepend.current.height+prepend.current.top;prepend.current=null;}else if(follow.current)el.scrollTop=el.scrollHeight;},[rows,limit,selected,liveFrame,renderedEvidence]);
  const displayed=groups.filter(g=>{
    const label=labels.get(key(g));
    return (!matches||matches.has(key(g)))&&groupMatches(label?.group,groupFilter)&&(!tagFilter||label?.tags.includes(tagFilter));
  });
  const sections=useMemo(()=>groupTree(displayed,g=>labels.get(key(g))?.group),[displayed,labels]);
  const favorites=displayed.filter(g=>labels.get(key(g))?.favorite);
  const [exportBusy,setExportBusy]=useState(false);
  const digest=chosen?.digest??group?.snapshots[0]?.digest;
  const originalCoverage=chosen&&group?.snapshots.find(s=>s.digest===chosen.digest)?.coverage;
  const coverage=chosen?{...originalCoverage,activePath:chosen.label==='Active path'?originalCoverage?.activePath:'partial'}:data?.historyCoverage;
  async function original(){if(!digest)return;try{inspect('Original archive JSON',await (await api(archiveURL(digest))).text());}catch(e){inspect('Original archive JSON unavailable',e.message)}}
  async function downloadMerged(){
    if((!group&&!rawOnly)||exportBusy)return;
    const g=group??{source:renderedSource(rawOnly)};setExportBusy(true);
    try{
      const r=await api(convURL(g,true));
      const name=g.source.conversationId.replace(/[^A-Za-z0-9_-]/g,'_').slice(0,100)||'conversation';
      download(await r.blob(),name+'-merged.json');
    }catch(e){inspect('Merged JSON download failed',e.message);}
    finally{setExportBusy(false);}
  }
  function resetFilter(){setLimit(60);follow.current=true;}
  return <div ref={shell} className={'shell '+(!sidebar?'sidebar-hidden':'')}>
    {sidebar&&<aside className="sidebar"><div className="brand"><Archive size={17}/><div><strong>Transcript Archive</strong></div><IconButton icon={PanelLeft} label="Hide sidebar" onClick={()=>setSidebar(false)}/></div>
      <label className="search"><Search size={16}/><Input aria-label="Search archive" placeholder="Search conversations…" value={query} maxLength={256} onChange={e=>setQuery(e.target.value)}/>{query&&<IconButton icon={X} label="Clear search" onClick={()=>setQuery('')}/>}</label>
      <div className="archive-filters"><NativeSelect size="sm" aria-label="Filter by group" value={groupFilter} onChange={e=>setGroupFilter(e.target.value)}><NativeSelectOption value="">All groups</NativeSelectOption><NativeSelectOption value="ungrouped">Ungrouped</NativeSelectOption>{groupNames.map(name=><NativeSelectOption key={name} value={'group:'+name}>{name}</NativeSelectOption>)}</NativeSelect><NativeSelect size="sm" aria-label="Filter by tag" value={tagFilter} onChange={e=>setTagFilter(e.target.value)}><NativeSelectOption value="">All tags</NativeSelectOption>{tags.map(tag=><NativeSelectOption key={tag}>{tag}</NativeSelectOption>)}</NativeSelect></div>
      {liveFrames.length>0&&<Collapsible defaultOpen className="live-list"><CollapsibleTrigger className="sidebar-heading live-heading"><ChevronRight className="disclosure-chevron" size={13}/>Live conversations <span>{liveFrames.length}</span></CollapsibleTrigger><CollapsibleContent className="live-content">{liveFrames.map(f=><Button variant="ghost" size="xs" key={f.conversationId} className={"thread "+(liveFrame?.conversationId===f.conversationId?"selected":"")} onClick={()=>choose({source:{provider:'chatgpt',conversationId:f.conversationId}})}><Activity size={15}/><span><strong>{f.title||"Live conversation"}</strong><small>{f.generating?"Generating":f.source==="observed-stream"?"Observed stream":f.source==="observed-network"?"Observed network":f.source==="waiting"?"Waiting for capture":"Connected"}</small></span></Button>)}</CollapsibleContent></Collapsible>}
      {displayedRendered.length>0&&<section className="live-list"><div className="sidebar-heading">Rendered-only archive</div>{displayedRendered.map(r=><Button key={r.conversationId} variant="ghost" size="xs" className={'thread '+(rawOnly?.conversationId===r.conversationId?'selected':'')} onClick={()=>choose({source:renderedSource(r)})}><FileText size={13}/><span><strong>{r.title||'Rendered conversation'}</strong><small>{date(r.observedAt)} · Identity unverified</small></span></Button>)}</section>}
      <div className="sidebar-heading">Conversations <span>{displayed.length}</span></div><nav aria-label="Conversations">{favorites.length>0&&<section className="favorites"><div className="sidebar-heading"><Star size={13}/> Favorites <span>{favorites.length}</span></div><ConversationRows items={favorites} labels={labels} selected={selected} choose={choose}/></section>}{sections.children.map(node=><GroupBranch key={node.path} node={node} labels={labels} selected={selected} choose={choose}/>)}{sections.items.length>0&&<GroupBranch key="ungrouped:" node={{path:'',name:'',count:sections.items.length,items:sections.items,children:[]}} labels={labels} selected={selected} choose={choose}/>}{ready&&!displayed.length&&!displayedRendered.length&&<p className="empty-small">No matching conversations.</p>}</nav>
      <footer className="sidebar-footer"><span className="live-dot"/>{indexError?'Index unavailable':syncConnected?'Local · LiveSync':'Local · Reconnecting'}<span>{invalid?invalid+' unreadable':''}</span><button className="action" onClick={async()=>{try{inspect('Archive storage usage (bytes)',await json('/api/storage'));}catch(e){setIndexError(e.message)}}}>Storage</button></footer></aside>}
    {sidebar&&<div className="sidebar-resizer" role="separator" aria-label="Resize sidebar" aria-orientation="vertical" aria-valuemin={180} aria-valuemax={650} aria-valuenow={sidebarWidth} tabIndex={0} onPointerDown={e=>{if(e.button!==0)return;dragging.current=true;e.currentTarget.setPointerCapture(e.pointerId);}} onPointerMove={e=>{if(dragging.current)changeWidth(e.clientX-shell.current.getBoundingClientRect().left);}} onPointerUp={e=>{if(dragging.current){dragging.current=false;persistWidth();}}} onPointerCancel={()=>{dragging.current=false;}} onKeyDown={e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();changeWidth(e.key==='Home'?180:e.key==='End'?650:widthRef.current+(e.key==='ArrowLeft'?-16:16));persistWidth();}}/>}
    <main className="workspace"><header className="topbar">{!sidebar&&<IconButton icon={PanelLeft} label="Show sidebar" onClick={()=>setSidebar(true)}/>}<div className="title-block"><h1>{data?.title||group?.snapshots[0]?.title||rawOnly?.title||liveFrame?.title||'Transcript Archive'}</h1><div className="title-meta"><small>{group?group.snapshots.length+' observations · '+(coverage?.activePath==='observed-complete'?'Observed path':'Partial history'):'Read-only conversation history'}</small>{group&&<OrganizationEditor key={selected+JSON.stringify([labels.get(selected)?.group,labels.get(selected)?.tags])} source={group.source} label={labels.get(selected)} onSave={saveOrganization} groupNames={groupNames} knownTags={tags}/>}</div></div><div className="top-actions">{group&&<IconButton icon={Star} label={labels.get(selected)?.favorite?'Remove from favorites':'Add to favorites'} aria-pressed={!!labels.get(selected)?.favorite} className={'action favorite-toggle '+(labels.get(selected)?.favorite?'is-favorite':'')} disabled={favoriteBusy} onClick={toggleFavorite}/>}{sourceURL&&<a href={sourceURL} target="_blank" rel="noreferrer" className="action" title="Open in ChatGPT"><ExternalLink size={15}/><span>Original</span></a>}{evidence.length>0&&<IconButton icon={FileText} label="Inspect saved rendered evidence" onClick={()=>inspect('Saved rendered evidence',evidence)}/>}
    {recovery?.count>0&&<IconButton icon={FileText} label="Inspect raw rendered observations" onClick={inspectRendered}/>}<IconButton icon={Braces} label="Inspect archive JSON" disabled={!digest} onClick={original}/><IconButton icon={Download} label="Download merged JSON" disabled={(!group&&!rawOnly)||exportBusy} onClick={downloadMerged}/></div></header>

    {data&&<div className="toolbar"><div className="filter-tabs" role="group" aria-label="Event filter">{[['all','All'],['reading','Reading'],['tools','Tools'],['activity','Activity'],['files','Files']].map(([id,label])=><Button variant="ghost" size="xs" key={id} className={filter===id?'active':''} aria-pressed={filter===id} onClick={()=>{setFilter(id);resetFilter()}}>{id==='tools'?<Code2 size={13}/>:id==='activity'?<Activity size={13}/>:null}{label}</Button>)}</div><label className="search find"><Search size={14}/><Input aria-label="Search current conversation" placeholder="Find in thread" value={find} onChange={e=>{setFind(e.target.value);resetFilter()}}/></label><NativeSelect size="sm" aria-label="Conversation path" value={path} onChange={e=>{setPath(e.target.value);resetFilter()}}>{data.coverage&&<NativeSelectOption value="merged">Merged view</NativeSelectOption>}{data.paths.map(p=><NativeSelectOption key={pathKey(p)} value={pathKey(p)}>{p.label} · {date(p.exportedAt)}</NativeSelectOption>)}</NativeSelect><IconButton icon={Code2} label={expanded?'Collapse tools':'Expand tools'} onClick={()=>setExpanded(!expanded)}/></div>}
    <div ref={viewport} className="viewport" onScroll={e=>{const el=e.currentTarget,near=el.scrollHeight-el.scrollTop-el.clientHeight<100;follow.current=near;setAtEnd(near);}}>
      {indexError&&<p className="notice">{indexError}</p>}
      {recovery?.error&&<p className="notice">Rendered recovery unavailable: {recovery.error}</p>}
      {error&&<div className="empty"><AlertCircle size={24}/><h2>Cannot load merged conversation</h2><p>{error}</p>{group?.snapshots.map(s=><button key={s.digest} className="quiet" onClick={()=>openOriginal(s.digest)}>Open original · {date(s.exportedAt)}</button>)}</div>}
      {!data&&!error&&!rawOnly&&(!liveFrame||group)&&<div className="empty"><Archive size={32}/><h2>{selected&&!group&&!liveFrame?'Live source disconnected':loading||!ready?'Loading archive…':'Select a conversation'}</h2><p>Open a chat in ChatGPT to add it to your local archive.</p></div>}
      {(data||rawOnly||liveFrame&&!group)&&!error&&<div className="timeline"><div className="timeline-note"><Clock size={14}/><span>{chosen?'Original observation':data?'Merged observations':'Awaiting first archive observation'} · {entries.length} events · {coverage?.revisions??'unknown'} revisions · assets {coverage?.assets??'unknown'}</span></div>
      {visible.length<rows.length&&<button className="load-more" onClick={()=>{const el=viewport.current;prepend.current={height:el.scrollHeight,top:el.scrollTop};setLimit(n=>n+60)}}>Load older · {rows.length-visible.length} more rows</button>}
      {!visible.length&&!rawOnly&&<div className="empty-small">No matching events.</div>}
      {visible.map(row=>row.kind==='tools'?<WorkGroup key={row.id} row={row} source={group?.source} inspect={inspect} expanded={expanded}/>:row.kind==='activity'?<ActivityEntry key={row.id} entry={row.entries[0]} source={group?.source} inspect={inspect}/>: <React.Fragment key={row.entries[0].message.providerId+':'+row.entries[0].message.role+':'+(identities.get(row.entries[0].message.providerId)>1?row.id:'')}><Message entry={row.entries[0]} source={group?.source} inspect={inspect}/>{!find.trim()&&['all','reading'].includes(filter)&&alignedEvidence.has(row.entries[0].id)&&<RecoveredResponse row={alignedEvidence.get(row.entries[0].id)} extension={extendDisplayed&&row.entries[0].id===lastVisible?.id?{text:liveTail,presentation:livePresentation}:null}/>}</React.Fragment>)}
      {rawOnly&&!recovery&&<p className="notice">Loading saved rendered observations…</p>}
      {rawOnly&&recovery?.latest&&<section className="message unbound-tail"><div className="message-meta"><span className="speaker">Rendered observation</span><small>Saved · identities unverified{recovery.latest.truncated?' · truncated':''}</small></div><RenderedContent text={recovery.latest.text} presentation={rawPresentation}/></section>}
      {path==='merged'&&data&&recovery?.count>0&&!find.trim()&&['all','reading'].includes(filter)&&<><div className="timeline-note"><FileText size={13}/><button className="quiet" onClick={inspectRendered}>Inspect {recovery.count} saved raw rendered observations · unverified identities</button></div>
      {lastVisible?.message.role==='user'&&!lastEvidence?.presentation&&recovery.latest&&<section className="message unbound-tail"><div className="message-meta"><span className="speaker">Saved browser observation</span><small>Unaligned · not assigned to a message</small></div><details className="recovery-variants"><summary>Read saved content (identity could not be resolved)</summary><RenderedContent text={recovery.latest.text} presentation={rawPresentation}/></details></section>}</>}
      {showTail&&<section className="message unbound-tail"><div className="message-meta"><span className="speaker">New browser text</span><small>Unbound · {liveFrame?.renderedAdmission?.status==='persisted'?'saved as rendered observation':liveFrame?.renderedAdmission?.status==='rejected'?'not saved':'durability unverified'}</small></div><RenderedContent text={liveProjection.tail} presentation={livePresentation}/></section>}
      {path==='merged'&&['all','reading'].includes(filter)&&!find.trim()&&<ArchiveCompleteness report={recovery?.completeness} frame={liveFrame} inspect={inspect}/>}
      <div className="end-note">{visible.length} of {rows.length} rows · Source order preserved{liveFrame&&path==='merged'&&<span role="status"> · {liveProjection.state==='unaligned'?'Connected; new content not aligned':liveProjection.state==='unbound-tail'?'Live browser text':liveFrame.generating?'Generating…':'Connected; no pending update'}{liveFrame.changedAt?' · Last content change '+date(liveFrame.changedAt):''} </span>}</div></div>}
    </div>{(data||liveFrame)&&!atEnd&&<button className="jump" onClick={()=>{follow.current=true;viewport.current.scrollTop=viewport.current.scrollHeight}}><ArrowDown size={16}/> Latest</button>}</main>
    <Inspector value={inspection} onClose={()=>setInspection(null)}/></div>;
}
// Report fatal rendering failures rather than leaving an empty viewport.
class ViewerErrorBoundary extends React.Component {
  state={error:null};
  static getDerivedStateFromError(error){return {error};}
  componentDidCatch(error,info){console.error('Transcript Viewer rendering failed',error,info.componentStack);}
  render(){
    if(this.state.error)return <main className="empty" role="alert" data-viewer-fatal="true"><h2>Viewer rendering failed</h2><p>{String(this.state.error.message??this.state.error)}</p><button className="quiet" onClick={()=>location.reload()}>Reload viewer</button></main>;
    return this.props.children;
  }
}
const colorScheme=matchMedia('(prefers-color-scheme: dark)');
function applyTheme(){document.documentElement.classList.toggle('dark',colorScheme.matches);}
applyTheme();colorScheme.addEventListener('change',applyTheme);
createRoot(document.getElementById('root')).render(<ViewerErrorBoundary><App/></ViewerErrorBoundary>);
