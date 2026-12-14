import {stableJson,validateSnapshot} from './index.mjs';
const UUID='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const uuid=new RegExp('^'+UUID+'$','i');
const route=new RegExp('^/backend-api/conversations/('+UUID+')(?:/(messages|versions))?$');
const treeRoute=new RegExp('^/backend-api/conversation/('+UUID+')$');
const fail=(ok,reason)=>{if(!ok) throw new TypeError(reason);};
const record=v=>v!==null && typeof v==='object' && !Array.isArray(v);
const validId=v=>typeof v==='string' && uuid.test(v);
const iso=v=>typeof v==='number' && Number.isFinite(v) && Math.abs(v)<=8640000000000 ? new Date(v*1000).toISOString():null;

// Match already observed ordinary browser responses. No network I/O.
export function classifyRequest({url,method}) {
  const reject=reason=>({match:null,reason});
  if(method!=='GET') return reject('method');
  let u;
  try {u=new URL(url);} catch {return reject('invalid-url');}
  if(u.origin!=='https://chatgpt.com'||u.username||u.password||u.hash)return reject('origin');
  const tree=treeRoute.exec(u.pathname);
  if(tree)return u.search?reject('query'):{match:{conversationId:tree[1],kind:'tree',cursor:null},reason:'admitted'};
  const m=route.exec(u.pathname);
  if(!m)return reject('endpoint');
  const kind=m[2]==='messages'?'history':m[2]==='versions'?'revision':'initial';
  const keys=kind==='revision'?['message_id']:['num_turns','include_has_versions',...(kind==='history'?['before']:[])];
  // Do not iterate cross-realm URLSearchParams. Query admission and its
  // diagnostic reason have a single owner; no query values are reported.
  const params=new Map();
  try{
    for(const pair of u.search.slice(1).split('&')){
      if(!pair)continue;
      const i=pair.indexOf('=');
      const decode=value=>decodeURIComponent(value.replace(/\+/g,' '));
      const key=decode(i<0?pair:pair.slice(0,i));
      const value=decode(i<0?'':pair.slice(i+1));
      if(!keys.includes(key)||params.has(key))return reject('query');
      params.set(key,value);
    }
  }catch{return reject('query');}
  const cursor=kind==='initial'?null:params.get(kind==='history'?'before':'message_id');
  if(kind!=='initial'&&!validId(cursor))return reject('query');
  const turns=params.get('num_turns')??null,versions=params.get('include_has_versions')??null;
  if(turns!==null&&!/^[1-9][0-9]{0,3}$/.test(turns)||versions!==null&&!['true','false'].includes(versions))return reject('query');
  return {match:{conversationId:m[1],kind,cursor},reason:'admitted'};
}
export const matchRequest=request=>classifyRequest(request).match;
const part=(kind,text='',language=null,availability='inline')=>({kind,text,language,availability});
export function visibleMessage(raw) {
  const role=raw.author?.role, meta=raw.metadata??{}, content=raw.content;
  if(meta.is_visually_hidden_from_conversation===true||raw.channel==='analysis'||raw.channel==='system'||
    ['user_editable_context','model_editable_context','thoughts','reasoning_recap'].includes(content?.content_type))return null;
  const recipient=raw.recipient;
  const toolCall=role==='assistant'&&typeof recipient==='string'&&recipient!=='all'&&
    /^[a-zA-Z][\w.-]{0,120}\.[\w.-]+$/.test(recipient)&&['code','text'].includes(content?.content_type);
  const toolResult=role==='tool'&&recipient==='all';
  const commentary=role==='assistant'&&recipient==='all'&&raw.channel==='commentary';
  if(!toolCall&&!toolResult&&!commentary&&!(recipient==='all'&&
    (role==='user'&&raw.channel==null||role==='assistant'&&raw.channel==='final')))return null;
  const parts=[];
  if(toolCall||toolResult){
    const texts=typeof content?.text==='string'?[content.text]:Array.isArray(content?.parts)?content.parts.filter(p=>typeof p==='string'):
      content?.content_type==='tether_browsing_display'?[content.result,content.summary].filter(t=>typeof t==='string'&&t.length):[];
    const omitted=texts.length===0||Array.isArray(content?.parts)&&texts.length!==content.parts.length;
    const tool=toolCall?recipient:typeof raw.author?.name==='string'?raw.author.name:'';
    const kind=toolCall?'tool-call':'tool-result';
    parts.push(part(kind,JSON.stringify({tool,contentType:content?.content_type??null,
      text:texts.join('\n'),omitted}),typeof content?.language==='string'?content.language:null,texts.length?'inline':'unavailable'));
  }else
  if(['text','multimodal_text'].includes(content?.content_type)&&Array.isArray(content.parts)){
    for(const p of content.parts){
      if(typeof p==='string')parts.push(part(commentary?'commentary':'markdown',p));
      else if(p?.content_type==='image_asset_pointer')parts.push(part('image','Image bytes not captured',null,'unavailable'));
      else parts.push(part('unsupported','Unsupported message part',null,'unavailable'));
    }
  }else parts.push(part('unsupported','Unsupported message content',null,'unavailable'));
  if(Array.isArray(meta.attachments))for(const a of meta.attachments){
    if(!record(a))continue;
    const attachment={id:typeof a.id==='string'?a.id:null,name:typeof a.name==='string'?a.name:null,
      mime:typeof a.mime_type==='string'?a.mime_type:null,size:Number.isSafeInteger(a.size)&&a.size>=0?a.size:null};
    parts.push(part('file',JSON.stringify(attachment),null,'reference-only'));
  }
  if(Array.isArray(meta.content_references))for(const ref of meta.content_references){
    if(ref?.type==='hidden')continue;
    const kind=ref?.category==='code_block'?'code':ref?.category==='writing_block'?'writing-block':null;
    if(ref?.type==='client_defined_widget'&&kind&&typeof ref.data?.content==='string')
      parts.push(part(kind,ref.data.content,kind==='code'&&typeof ref.data.language==='string'?ref.data.language:null));
    else parts.push(part('unsupported','Unsupported content reference',null,'unavailable'));
  }
  if(Array.isArray(meta.citations)&&meta.citations.length)parts.push(part('citation','Citation details not captured',null,'unavailable'));
  return {providerId:raw.id,role,createdAt:iso(raw.create_time),
    parentProviderId:validId(meta.parent_id)?meta.parent_id:null,parts,hasVersions:meta.has_versions===true};
}
function records(raw) {
  fail(Array.isArray(raw)&&raw.length>0,'Invalid message array');
  const ids=new Set();
  return raw.map(r=>{
    fail(record(r)&&validId(r.id)&&!ids.has(r.id),'Invalid or duplicate record ID');
    ids.add(r.id);
    return {id:r.id,message:visibleMessage(r)};
  });
}
function page(request,response) {
  fail(record(response)&&(request.kind==='initial'?response.conversation_id===request.conversationId:
    response.conversation_id==null||response.conversation_id===request.conversationId),'Response identity mismatch');
  const rows=records(response.messages), info=response.page_info;
  fail(record(info)&&typeof info.has_previous_page==='boolean'&&typeof info.has_next_page==='boolean'&&
    info.start_cursor===rows[0].id&&info.end_cursor===rows.at(-1).id,'Invalid cursor boundaries');
  fail(request.kind==='initial'?!info.has_next_page&&response.current_node===info.end_cursor:
    info.has_next_page&&!rows.some(r=>r.id===request.cursor),'Invalid page direction');
  return {rows,start:info.start_cursor,previous:info.has_previous_page,root:request.kind==='initial'?
    {title:typeof response.title==='string'?response.title:'',createdAt:iso(response.create_time),updatedAt:iso(response.update_time)}:null};
}
// Full-tree transport, as used by Hansard Browser 0.8.0.0. Graph keys
// are locators, not provider message IDs. Never infer ancestry from timestamps.
function treePage(request,response){
  fail(record(response)&&record(response.mapping)&&typeof response.current_node==='string','Invalid conversation tree');
  for(const key of ['conversation_id','id'])if(response[key]!=null)
    fail(response[key]===request.conversationId,'Response identity mismatch');
  const graph=new Map(),ids=new Set(),nodes=Object.entries(response.mapping);
  fail(nodes.length>0&&nodes.length<=50000,'Conversation tree node budget');
  const locator=id=>typeof id==='string'&&id.length>0&&id.length<=256;
  for(const [key,node] of nodes){
    fail(locator(key)&&record(node)&&node.id===key&&(node.parent===null||locator(node.parent))&&Array.isArray(node.children)&&
      node.children.every(locator)&&new Set(node.children).size===node.children.length,'Invalid conversation tree node');
    let message=null;
    if(node.message!==null){
      const raw=node.message;
      fail(record(raw)&&validId(raw.id)&&!ids.has(raw.id),'Invalid or duplicate record ID');
      ids.add(raw.id);
      // Old public terminal text may lack a channel. Restrict this exception
      // to explicitly completed, public terminal assistant text, and reuse
      // the existing hidden-content filter (no reasoning or opaque metadata).
      const legacy=raw.author?.role==='assistant'&&raw.channel==null&&raw.recipient==='all'&&
        raw.status==='finished_successfully'&&raw.end_turn===true&&['text','multimodal_text'].includes(raw.content?.content_type);
      message=visibleMessage(legacy?{...raw,channel:'final'}:raw);
    }
    graph.set(key,{parent:node.parent,children:node.children,message,status:node.message?.status,role:node.message?.author?.role,endTurn:node.message?.end_turn});
  }
  const roots=[];
  for(const [key,node] of graph){
    if(node.parent===null)roots.push(key);
    else fail(graph.has(node.parent),'Missing parent in conversation tree');
    for(const child of node.children)fail(graph.get(child)?.parent===key,'Inconsistent conversation tree edge');
  }
  fail(roots.length===1,'Conversation tree root is ambiguous');
  // Traversal checks disconnected nodes, cycles and reciprocal parent edges
  // in O(V+E). Parent identity for a visible record comes from the graph.
  const visited=new Set(),stack=[[roots[0],null]];
  while(stack.length){
    const [key,previous]=stack.pop(),node=graph.get(key);
    fail(!visited.has(key),'Conversation tree cycle');visited.add(key);
    const parent=node.message?node.message.providerId:previous;
    if(node.message)node.message={...node.message,parentProviderId:previous};
    for(const child of node.children)stack.push([child,parent]);
  }
  fail(visited.size===graph.size&&graph.has(response.current_node),'Disconnected conversation tree or current node');
  const ancestry=leaf=>{
    const path=[];let key=leaf;
    while(key!==null){path.push(key);key=graph.get(key).parent;}
    return path.reverse();
  };
  const selected=ancestry(response.current_node),selectedIndex=new Map(selected.map((key,i)=>[key,i]));
  for(let i=selected.length-1;i>=0;i--){
    const node=graph.get(selected[i]);
    if(node.role==='user'||node.endTurn===true&&node.status!=='in_progress')break;
    if(node.status==='in_progress')throw Object.assign(new TypeError('Active conversation tree is still generating'),{code:'generating'});
  }
  const rows=selected.map(id=>({id,message:graph.get(id).message}));
  fail(rows.some(r=>r.message),'No visible conversation messages');
  // Retain alternate leaf paths in the existing observed-revision model.
  // Anchors name the selected branch's next visible message (or its final
  // visible message if it ends at a fork); they do not claim equal identity.
  const following=new Array(selected.length);let next=null;
  for(let i=selected.length-1;i>=0;i--){following[i]=next;if(rows[i].message)next=rows[i].message;}
  const last=rows.findLast(r=>r.message).message,branches=new Map();
  let references=0;
  // Bound expansion before constructing a potentially quadratic path set.
  // Every visited alternate edge already has a single parent.
  const leaves=[...graph.keys()].filter(key=>!graph.get(key).children.length&&!selectedIndex.has(key)).sort();
  for(const leaf of leaves){
    const suffix=[];let key=leaf;
    while(!selectedIndex.has(key)){
      fail(++references<=200000,'Conversation tree branch budget');
      const node=graph.get(key);if(node.message)suffix.push({id:key,message:node.message});
      key=node.parent;
    }
    if(!suffix.length)continue;
    const fork=selectedIndex.get(key),anchor=following[fork]??last;
    if(!branches.has(anchor.providerId))branches.set(anchor.providerId,[]);
    branches.get(anchor.providerId).push(suffix.reverse());
  }
  // Preserve the raw-record count, including hidden and alternative nodes,
  // without storing private metadata or promoting hidden messages.
  return {rows,start:rows[0].id,previous:false,root:{title:typeof response.title==='string'?response.title:'',
    createdAt:iso(response.create_time),updatedAt:iso(response.update_time)},branches:[...branches],rawRecordCount:nodes.length};
}
// Recognize schema before an observation can replace the active acquisition
// epoch. The assembler and ingress use this same decoder.
export function decodeObservedResponse(request,response){
  if(request.kind==='tree')return treePage(request,response);
  if(request.kind!=='revision')return page(request,response);
  fail(Array.isArray(response)&&response.length>0,'Invalid revision array');
  return response.map(records);
}
// Epoch isolation is necessary but does not establish currentness.
export function assembleChatGPT({conversationId,tabId,epoch,captures,id,exportedAt}) {
  fail(validId(conversationId)&&Number.isSafeInteger(tabId)&&tabId>=0&&typeof epoch==='string'&&epoch.length>0&&Array.isArray(captures),'Invalid acquisition scope');
  const pages=new Map(),versions=new Map();
  for(const c of captures){
    const request=matchRequest(c);
    fail(request?.conversationId===conversationId&&c.tabId===tabId&&c.epoch===epoch&&c.status===200,'Capture scope mismatch');
    const response=typeof c.response==='string'?JSON.parse(c.response):c.response;
    const store=request.kind==='revision'?versions:pages;
    const value=decodeObservedResponse(request,response);
    if(store.has(request.cursor))fail(stableJson(store.get(request.cursor))===stableJson(value),'Conflicting capture');
    else store.set(request.cursor,value);
  }
  fail(pages.has(null),'Initial response missing');
  const root=pages.get(null),seen=new Set(),seenIds=new Set(),chain=[];
  fail(root.branches===undefined||pages.size===1,'Mixed conversation tree and paginated history');
  let cursor=null;
  while(pages.has(cursor)){
    fail(!seen.has(cursor),'Cursor cycle');
    seen.add(cursor);
    const p=pages.get(cursor);
    for(const r of p.rows){fail(!seenIds.has(r.id),'Overlapping pages');seenIds.add(r.id);}
    chain.push(p);
    if(!p.previous)break;
    cursor=p.start;
  }
  fail(seen.size===pages.size,'Disconnected page');
  chain.reverse();
  const messages={},entities=new Map();
  function path(rows){
    return rows.filter(r=>r.message!==null).map(({message})=>{
      const signature=stableJson(message);
      if(!entities.has(signature)){
        const entity='m'+entities.size;
        entities.set(signature,entity);messages[entity]=message;
      }
      return entities.get(signature);
    });
  }
  const branches=new Map(root.branches??[]),branchAnchors=new Set(branches.keys());
  // Set the local revision-navigation flag from observed divergence before
  // entity identity is calculated. Do not mutate or duplicate raw records.
  const decorate=rows=>rows.map(r=>r.message&&branchAnchors.has(r.message.providerId)?
    {...r,message:{...r.message,hasVersions:true}}:r);
  const activePath=path(decorate(chain.flatMap(p=>p.rows))), revisions=[], handled=new Set(), observedAnchors=new Set();
  for(;;){
    const next=Object.entries(messages).find(([key,m])=>m.hasVersions&&!handled.has(key));
    if(!next)break;
    const [key,m]=next;handled.add(key);
    const archived=versions.get(m.providerId);
    if(archived){versions.delete(m.providerId);observedAnchors.add(m.providerId);}
    const alternate=branches.get(m.providerId);if(alternate)branches.delete(m.providerId);
    const paths=[...alternate??[],...archived??[]].map(rows=>path(decorate(rows)));
    revisions.push({anchorMessageId:key,paths,coverage:paths.length?'partial':'not-loaded'});
  }
  for(const providerId of observedAnchors)fail(Object.values(messages).filter(m=>m.providerId===providerId&&m.hasVersions).length===1,'Ambiguous revision anchor');
  fail(versions.size===0&&branches.size===0,'Unattributed revision response');
  return validateSnapshot({schemaVersion:1,id,source:{provider:'chatgpt',conversationId},...root.root,exportedAt,
    capture:{method:'observed-network',freshness:'unverified',rawRecordCount:root.rawRecordCount??seenIds.size},
    coverage:{activePath:chain[0].previous?'partial':'observed-complete',revisions:revisions.some(r=>r.paths.length)?'partial':'not-loaded',assets:'unavailable'},
    messages,activePath,revisions});
}
