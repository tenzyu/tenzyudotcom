import {artifactBlocks,normalizeAnchor} from '../../../packages/transcript-core/src/rich-source.mjs';
import {HTML,SVG,SVG_NS,ATTR,safeAttr,validateArtifact,ARTIFACT_MAX_BYTES} from '../../../packages/transcript-core/src/presentation-artifact.mjs';
import {semanticDigest,sha256Text} from '../../../packages/transcript-core/src/index.mjs';
import {webURL} from '../../../packages/transcript-core/src/web-url.mjs';
const omit=new Set('script style link meta iframe object embed canvas video audio input textarea select option form button nav aside header footer template noscript details dialog'.split(' '));
const roles=new Set('navigation banner contentinfo dialog textbox button menu toolbar search complementary'.split(' '));
const paint='fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset opacity font-family font-size font-weight font-style text-anchor dominant-baseline stop-color stop-opacity'.split(' ');
export function visible(el,cs){
  return !el.hidden&&el.getAttribute('aria-hidden')!=='true'&&!el.hasAttribute('contenteditable')&&cs.display!=='none'&&cs.visibility==='visible'&&cs.opacity!=='0';
}
export function excluded(el){return omit.has(el.localName.toLowerCase())||roles.has(el.getAttribute('role'))||el.hasAttribute('contenteditable');}
export function captureHTMLShape(n,cs){
  const tag=n.localName,win=n.ownerDocument.defaultView,inline=tag!=='br'&&['inline','contents'].includes(cs.display);
  const out=HTML.has(tag)?tag:inline?'span':'div',attrs={'data-flow':inline?'inline':'block'};
  if(out==='td'||out==='th')for(const k of ['colspan','rowspan']){const v=n.getAttribute(k);if(v&&/^[1-9][0-9]?$/.test(v))attrs[k]=v;}
  if(out==='a'){const url=webURL(n.getAttribute('href'));if(url)attrs.href=url;}
  if(['div','span','section'].includes(out)){
    if(['grid','inline-grid'].includes(cs.display)){
      const tracks=cs.gridTemplateColumns?.match(/(?:^|\s)\d+(?:\.\d+)?px(?=\s|$)/g)?.length??0;
      if(tracks>=1&&tracks<=4)attrs['data-layout']='grid-'+tracks;
    }else if(['flex','inline-flex'].includes(cs.display)&&cs.flexDirection==='row'&&n.children.length>=2)attrs['data-layout']='row';
    if(!inline&&parseFloat(cs.borderRadius)>=4&&parseFloat(cs.borderTopWidth)>0&&parseFloat(cs.paddingTop)>=4)attrs['data-surface']='card';
    const fontSize=parseFloat(cs.fontSize),parent=n.parentElement?win.getComputedStyle(n.parentElement):cs;
    const parentSize=parseFloat(parent.fontSize);
    if(fontSize>=24&&fontSize>parentSize*1.15)attrs['data-size']='metric';
    else if(fontSize>=17&&fontSize>parentSize*1.12)attrs['data-size']='large';
    else if(fontSize<=12&&fontSize<parentSize)attrs['data-size']='small';
    if(Number(cs.fontWeight)>=600&&Number(parent.fontWeight)<600)attrs['data-weight']='strong';
  }
  return [out,attrs];
}
export function captureArtifact(element,anchors){
  const doc=element.ownerDocument,win=doc.defaultView;let count=0;
  function node(n,depth,svg=false){
    if(++count>3000||depth>48)throw Error('Presentation node budget exceeded');
    if(n.nodeType===3)return n.nodeValue;
    if(n.nodeType!==1)return null;
    const tag=n.localName,inside=svg||n.namespaceURI===SVG_NS,cs=win.getComputedStyle(n);
    if(inside){
      if(!SVG.has(tag))throw Error('Unsupported SVG element');
      if(!visible(n,cs))return null;
      const attrs={};
      for(const key of ATTR){
        const value=n.getAttribute(key);if(value!==null){if(!safeAttr(key,value))throw Error('Unsafe SVG reference');attrs[key]=value;}
      }
      for(const key of paint){
        let value=cs.getPropertyValue(key);
        const match=/^url\(["']?(.*?)["']?\)$/.exec(value);
        if(match&&!match[1].startsWith('#')){
          try{const u=new URL(match[1],doc.URL),origin=new URL(doc.URL);if(u.origin===origin.origin&&u.pathname===origin.pathname&&u.search===origin.search)value='url('+u.hash+')';}catch{}
        }
        if(value&&safeAttr(key,value))attrs[key]=value;
        else if(value&&/url\s*\(/i.test(value)&&!attrs[key])throw Error('Unsupported SVG paint');
      }
      if(tag==='svg'){
        const rect=n.getBoundingClientRect();
        if(rect.width<40||rect.height<25)return null;
        if(!attrs.viewBox)attrs.viewBox='0 0 '+rect.width+' '+rect.height;
        delete attrs.width;delete attrs.height;
      }
      return [tag,attrs,[...n.childNodes].map(child=>node(child,depth+1,true)).filter(x=>x!==null)];
    }
    if(excluded(n)||!visible(n,cs))return null;
    if(tag==='img')throw Error('Image requires a separate materialized attachment');
    const [out,attrs]=captureHTMLShape(n,cs);
    const children=[...n.childNodes].map(child=>node(child,depth+1,false)).filter(x=>x!==null);
    if(!children.length&&!['hr','br'].includes(out))return null;
    return [out,attrs,children];
  }
  const result=node(element,0);if(!result)throw Error('No rendered artifact');
  return validateArtifact({version:1,node:result},anchors);
}
// Build an index only of requested text anchors. Keep the innermost matching
// elements so a span and its parent do not count as two independent matches.
export function indexAnchors(root,anchors){
  const doc=root.ownerDocument,win=doc.defaultView,wanted=new Set(anchors),hits=new Map();
  const walker=doc.createTreeWalker(root,1);let el,count=0;
  while((el=walker.nextNode())){
    if(++count>20000)return null;
    const text=el.textContent??'';if(text.length>512)continue;
    const t=normalizeAnchor(text);if(!wanted.has(t))continue;
    let eligible=true;
    for(let p=el;p&&p!==root;p=p.parentElement){if(excluded(p)||!visible(p,win.getComputedStyle(p))){eligible=false;break;}}
    if(!eligible)continue;
    const prior=hits.get(t)??[];
    if(prior.some(p=>el.contains(p)))continue;
    hits.set(t,[...prior.filter(p=>!p.contains(el)),el].slice(0,8));
  }
  return hits;
}
export function matchArtifact(root,anchors,index=indexAnchors(root,anchors)){
  if(!index)return null;
  const hits=anchors.map(a=>index.get(a)??[]);
  if(hits.some(h=>!h.length||h.length>=8))return null;
  // Search for the unique smallest region containing the entire ordered anchor
  // set. Individual labels may recur elsewhere in the conversation.
  const possible=new Set();
  for(const leaf of hits[0]){
    for(let p=leaf;p&&p!==root;p=p.parentElement){
      if(hits.every(h=>h.some(e=>p.contains(e)))){possible.add(p);break;}
    }
  }
  const minimal=[...possible].filter(p=>![...possible].some(q=>q!==p&&p.contains(q)));
  if(minimal.length!==1)return null;
  let common=minimal[0];if(common.closest('svg'))common=common.closest('svg');
  if(common===root||!root.contains(common)||common.querySelector('textarea,[contenteditable],iframe,form,[role="textbox"]'))return null;
  const length=normalizeAnchor(common.textContent??'').length,anchorLength=anchors.reduce((n,a)=>n+a.length,0);
  if(length>32000||length>Math.max(1200,anchorLength*12)||common.querySelectorAll('*').length>2000)return null;
  const ordered=hits.map(h=>h.filter(e=>common.contains(e)));
  if(ordered.some(h=>h.length!==1))return null;
  for(let i=1;i<ordered.length;i++)if(!(ordered[i-1][0].compareDocumentPosition(ordered[i][0])&4))return null;
  return common;
}
export async function presentationCandidates(snapshot){
  const result=[];
  for(const messageId of snapshot.activePath){
    const m=snapshot.messages[messageId];if(m?.role!=='assistant')continue;
    for(const [part,p] of m.parts.entries()){
      if(!['markdown','writing-block'].includes(p.kind)||p.availability!=='inline')continue;
      const blocks=artifactBlocks(p.text);if(!blocks.length)continue;
      // One content identity per part, not a copy of the entire source per
      // block. JSON preserves exact string identity, including lone surrogates.
      const partDigest=await sha256Text(JSON.stringify([m.providerId,part,p.text]));
      for(const b of blocks)result.push({messageId,part,block:b.index,anchors:b.anchors,key:partDigest+':'+b.index});
    }
  }
  const counts=new Map();for(const b of result){const k=JSON.stringify([...b.anchors].sort());counts.set(k,(counts.get(k)??0)+1);}
  return result.filter(b=>counts.get(JSON.stringify([...b.anchors].sort()))===1).slice(-256);
}
export function createPresentationCollector({request,getToken,status=()=>{}}){
  const candidateCache=new WeakMap();
  let running=false,saved=new Set(),scope='';
  function http(opts){return new Promise((resolve,reject)=>request({...opts,anonymous:true,redirect:'error',timeout:15000,
    onload:r=>{if(r.status!==200||r.finalUrl&&r.finalUrl!==opts.url)return reject(Error('Artifact HTTP '+r.status));try{resolve(JSON.parse(r.responseText));}catch{reject(Error('Invalid artifact receipt'));}},
    onerror:()=>reject(Error('Artifact receiver unavailable')),ontimeout:()=>reject(Error('Artifact timeout')),onabort:()=>reject(Error('Artifact aborted'))}));}
  return async function collect(document,snapshot,stillCurrent=()=>true){
    if(running||!snapshot||document.visibilityState!=='visible')return;
    running=true;
    try{
      if(scope!==snapshot.source.conversationId){scope=snapshot.source.conversationId;saved=new Set();}
      // The archive owns snapshot lifetime. A collector must not keep the
      // previous conversation alive merely to avoid rescanning an active one.
      let blocks=candidateCache.get(snapshot);
      if(!blocks){blocks=await presentationCandidates(snapshot);candidateCache.set(snapshot,blocks);}
      if(!stillCurrent())return;
      const roots=[...document.querySelectorAll('main,[role="main"]')].filter(el=>!el.parentElement?.closest('main,[role="main"]'));
      if(roots.length!==1||!stillCurrent())return;
      const pending=blocks.filter(b=>!saved.has(b.key));
      if(!pending.length||saved.size>=128){if(!blocks.length)status('No eligible rich blocks');return;}
      const token=await getToken();if(!/^[a-f0-9]{64}$/.test(token))return;
      const digest=await semanticDigest(snapshot);
      const index=indexAnchors(roots[0],pending.flatMap(b=>b.anchors));let attempted=0;
      if(!index){status('Rendered region exceeds scan budget');return;}
      for(const item of pending){
        if(attempted>=8||saved.size>=128||!stillCurrent())break;
        const element=matchArtifact(roots[0],item.anchors,index);if(!element)continue;
        attempted++;
        const endpoint='http://127.0.0.1:17383/v1/presentation?'+new URLSearchParams({id:digest,message:item.messageId,part:String(item.part),block:String(item.block)});
        const headers={Authorization:'Bearer '+token};
        const receipt=await http({method:'GET',url:endpoint,headers});if(!stillCurrent())break;
        if(!receipt.archived){
          let artifact;try{
            // Recheck the element after the asynchronous status request.
            if(!element.isConnected||!stillCurrent())continue;
            artifact=captureArtifact(element,item.anchors);
          }catch(e){status('Artifact rejected: '+e.message);continue;}
          const data=JSON.stringify(artifact);
          if(new TextEncoder().encode(data).length>ARTIFACT_MAX_BYTES)continue;
          const result=await http({method:'POST',url:endpoint,headers:{...headers,'Content-Type':'application/json'},data});
          if(result.archived!==true)throw Error('Artifact commit not acknowledged');
        }
        saved.add(item.key);status('Archived presentation · '+saved.size+' matched blocks');
      }
      if(!attempted&&!saved.size)status('Waiting for uniquely matched rendered blocks');
    }finally{running=false;}
  };
}
