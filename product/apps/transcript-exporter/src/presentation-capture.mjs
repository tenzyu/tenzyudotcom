import {HTML_TAGS,SVG_TAGS,SVG_ATTRS,SVG_NS,STYLE_KEYS,safeStyle,safeSvgAttr,validateSurface,SURFACE_BYTES,SURFACE_NODES,SURFACE_DEPTH} from '../../../packages/transcript-core/src/presentation.mjs';
const encoder=new TextEncoder(),bytes=x=>encoder.encode(JSON.stringify(x)).byteLength;
const omit=new Set('script style link meta iframe object embed canvas video audio input textarea select option form button nav aside header footer template noscript'.split(' '));
const inherited=new Set('color font-family font-size font-weight font-style line-height letter-spacing text-align white-space overflow-wrap word-break'.split(' '));
const ignored=new Set(['normal','none','auto','0px','0','rgba(0, 0, 0, 0)','1','stretch','row','nowrap','visible']);
const svgPaint=['fill','fill-opacity','fill-rule','stroke','stroke-width','stroke-opacity','stroke-linecap','stroke-linejoin','stroke-dasharray','opacity','font-family','font-size','font-weight','font-style','text-anchor','dominant-baseline','stop-color','stop-opacity'];
const readStyle=(el)=>el.ownerDocument.defaultView.getComputedStyle(el);
function visible(el,cs){
  if(el.hidden||el.getAttribute('aria-hidden')==='true'||el.hasAttribute('contenteditable')||cs.display==='none'||cs.visibility!=='visible'||cs.opacity==='0'||cs.contentVisibility==='hidden')return false;
  const rect=el.getBoundingClientRect();
  if(cs.display!=='contents'&&rect.width<=1&&rect.height<=1&&cs.overflow==='hidden')return false;
  return true;
}
function htmlStyle(cs,parent){
  const out={};
  for(const key of STYLE_KEYS){
    const value=cs.getPropertyValue(key);
    if(!value||!safeStyle(key,value)||inherited.has(key)&&parent?.getPropertyValue(key)===value)continue;
    if(!inherited.has(key)&&ignored.has(value))continue;
    out[key]=value;
  }
  return out;
}
function diagram(el){
  const rect=el.getBoundingClientRect();
  if(rect.width<40||rect.height<25)return null; // omit toolbar icons
  let count=0;
  function visit(node,depth){
    if(++count>800||depth>32)throw Error('Diagram budget exceeded');
    if(node.nodeType===3)return node.nodeValue;
    if(node.nodeType!==1)return null;
    const tag=node.localName;
    if(!SVG_TAGS.has(tag))throw Error('Unsupported diagram element');
    const attrs={};
    for(const key of SVG_ATTRS){
      const value=node.getAttribute(key);
      if(value!==null){if(!safeSvgAttr(key,value))throw Error('Unsupported diagram reference');attrs[key]=value;}
    }
    const cs=readStyle(node);
    if(cs.display==='none'||cs.visibility==='hidden')return null;
    for(const key of svgPaint){
      const value=cs.getPropertyValue(key);
      if(value&&safeSvgAttr(key,value))attrs[key]=value;
      else if(value&&/url\s*\(/i.test(value)&&!attrs[key])throw Error('Unsupported diagram paint');
    }
    const children=Array.from(node.childNodes).map(n=>visit(n,depth+1)).filter(n=>n!==null);
    if(tag==='svg'&&depth===0){
      if(!attrs.viewBox)attrs.viewBox='0 0 '+rect.width+' '+rect.height;
      delete attrs.width;delete attrs.height;
    }
    return [tag,attrs,{},children];
  }
  try{
    const result=visit(el,0);
    if(!result)return null;
    // Never retain a drawing whose required local references are missing.
    const ids=new Set(),refs=[];
    const collect=n=>{if(typeof n==='string')return;const [,attrs,,children]=n;if(attrs.id)ids.add(attrs.id);for(const [key,val] of Object.entries(attrs)){if(key==='href')refs.push(val.slice(1));else if(/^url\(#/.test(val))refs.push(val.slice(5,-1));}children.forEach(collect);};
    collect(result);if(refs.some(id=>!ids.has(id)))throw Error('Unresolved diagram reference');
    return {node:result,count};
  }catch{return {node:['p',{}, {},['Diagram unavailable: unsupported rendered content.']],count:2};}
}
// Traverse from the newest end of the rendered main landmark. Older content
// is omitted as a whole when the bounded working set is exhausted.
export function captureSurface(document){
  const roots=Array.from(document.querySelectorAll('main,[role="main"]')).filter(n=>!n.closest('main main,[role="main"] [role="main"]'));
  const root=roots.length===1?roots[0]:null;
  if(!root||!root.isConnected)return null;
  const rootStyle=readStyle(root);if(!visible(root,rootStyle))return null;
  let remaining=SURFACE_BYTES-512,count=0,truncated=false,visited=0;
  function reserve(value,n=1){const size=bytes(value)+8;if(size>remaining||count+n>SURFACE_NODES-8){truncated=true;return false;}remaining-=size;count+=n;return true;}
  function visit(node,depth,parent){
    if(++visited>16000||depth>SURFACE_DEPTH-2){truncated=true;return null;}
    if(remaining<128||count>=SURFACE_NODES-8){truncated=true;return null;}
    if(node.nodeType===3){
      const raw=node.nodeValue??'';
      if(!raw.trim()&&!/pre/.test(parent?.whiteSpace??''))return raw.includes('\n')?' ':raw?' ':null;
      let value=raw;if(value.length>16000){value=value.slice(-16000);truncated=true;}
      if(!reserve(value))return null;return value;
    }
    if(node.nodeType!==1)return null;
    const original=node.localName.toLowerCase(),role=node.getAttribute('role');
    if(omit.has(original)||['navigation','banner','contentinfo','dialog','textbox','button','menu','toolbar','search','complementary'].includes(role)||node.hasAttribute('contenteditable'))return null;
    const cs=readStyle(node);if(!visible(node,cs))return null;
    if(node.namespaceURI===SVG_NS){
      if(original!=='svg')return null;
      const svg=diagram(node);if(!svg)return null;
      return reserve(svg.node,svg.count)?svg.node:null;
    }
    if(original==='img')return reserve(['span',{}, {},['Image not included in live surface.']],2)?['span',{}, {},['Image not included in live surface.']]:null;
    const tag=HTML_TAGS.has(original)&&original!=='main'?original:cs.display==='inline'?'span':'div';
    const attrs={};if(['td','th'].includes(tag))for(const k of ['colspan','rowspan']){const v=node.getAttribute(k);if(v&&/^[1-9][0-9]?$/.test(v))attrs[k]=v;}
    const style=htmlStyle(cs,parent),out=[tag,attrs,style,[]];
    if(!reserve(out))return null;
    for(let i=node.childNodes.length-1;i>=0;i--){
      if(remaining<128||count>=SURFACE_NODES-8||visited>16000){truncated=true;break;}
      const child=visit(node.childNodes[i],depth+1,cs);if(child!==null)out[3].unshift(child);
    }
    if(!out[3].length&&!['br','hr'].includes(tag))return null;
    return out;
  }
  const wrapper=['div',{},htmlStyle(rootStyle,null),[]];if(!reserve(wrapper))return null;
  for(let i=root.childNodes.length-1;i>=0;i--){
    if(remaining<128||count>=SURFACE_NODES-8||visited>16000){truncated=true;break;}
    const child=visit(root.childNodes[i],1,rootStyle);if(child!==null)wrapper[3].unshift(child);
  }
  if(!wrapper[3].length)return null;
  return validateSurface({version:1,truncated,nodes:[wrapper]});
}
export function createSurfaceReader(document){
  let root=null,scope=null,dirty=true,cache=null,last=0,observer=null;
  return function read(id){
    const next=document.querySelector('main,[role="main"]');
    if(next!==root||scope!==id){
      observer?.disconnect();root=next;scope=id;cache=null;dirty=true;
      if(root){observer=new document.defaultView.MutationObserver(()=>{dirty=true;});observer.observe(root,{subtree:true,childList:true,characterData:true,attributes:true});}
    }
    // Periodic reconciliation also sees CSS/layout changes without DOM mutations.
    if(dirty||Date.now()-last>=5000){dirty=false;last=Date.now();cache=captureSurface(document);}
    return cache;
  };
}
