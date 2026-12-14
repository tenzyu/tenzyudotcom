import {normalizeAnchor} from './rich-source.mjs';
import {webURL} from './web-url.mjs';
export const ARTIFACT_MAX_BYTES=512*1024,ARTIFACT_MAX_NODES=3000;
export const HTML=new Set('div span p section strong em b i small code pre ul ol li dl dt dd table thead tbody tfoot tr th td blockquote h1 h2 h3 h4 h5 h6 hr br figure figcaption a del u sup sub'.split(' '));
export const SVG=new Set('svg g rect circle ellipse line polyline polygon path text tspan defs linearGradient radialGradient stop clipPath mask pattern symbol title desc'.split(' '));
export const SVG_NS='http://www.w3.org/2000/svg';
export const ATTR=new Set('id viewBox preserveAspectRatio width height x y x1 y1 x2 y2 cx cy r rx ry d points transform fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset opacity font-family font-size font-weight font-style text-anchor dominant-baseline alignment-baseline letter-spacing textLength lengthAdjust offset stop-color stop-opacity gradientUnits gradientTransform spreadMethod clip-path clip-rule clipPathUnits mask maskUnits maskContentUnits patternUnits patternContentUnits patternTransform vector-effect href'.split(' '));
const idPattern=/^[A-Za-z0-9_.:-]{1,128}$/;
export function safeAttr(key,value){
  if(!ATTR.has(key)||typeof value!=='string'||value.length>16384||/[\u0000-\u001f<>;\\]/.test(value))return false;
  if(key==='id')return idPattern.test(value);
  if(key==='href')return value.startsWith('#')&&idPattern.test(value.slice(1));
  if(/url\s*\(/i.test(value))return /^url\(#[A-Za-z0-9_.:-]{1,128}\)$/.test(value)&&['fill','stroke','clip-path','mask'].includes(key);
  return !/javascript:|data:|https?:|@import/i.test(value);
}
// Semantic presentation tokens are an allowlist, never source CSS or classes.
const htmlTokens={'data-flow':new Set(['block','inline']),'data-layout':new Set(['row','grid-1','grid-2','grid-3','grid-4']),'data-surface':new Set(['card']),'data-size':new Set(['small','large','metric']),'data-weight':new Set(['strong'])};
export function safeHTMLAttr(tag,key,value){
  if(typeof value!=='string')return false;
  if(key==='href')return tag==='a'&&webURL(value)!==null;
  if(['colspan','rowspan'].includes(key))return ['td','th'].includes(tag)&&/^[1-9][0-9]?$/.test(value);
  return Object.hasOwn(htmlTokens,key)&&htmlTokens[key].has(value);
}
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
export function artifactText(node){
  if(typeof node==='string')return node;
  return node[2].map(artifactText).join(' ');
}
export function validateArtifact(value,anchors=[]){
  if(!object(value)||value.version!==1||!Array.isArray(value.node))throw Error('Invalid presentation artifact');
  let count=0;
  function visit(n,depth,svg=false,scope=null){
    if(++count>ARTIFACT_MAX_NODES||depth>48)throw Error('Presentation node budget exceeded');
    if(typeof n==='string'){if(n.length>32000)throw Error('Presentation text too long');return n;}
    if(!Array.isArray(n)||n.length!==3)throw Error('Invalid presentation node');
    const [tag,attrs,children]=n,inside=svg||tag==='svg';
    if(typeof tag!=='string'||!(inside?SVG:HTML).has(tag)||!object(attrs)||!Array.isArray(children)||Object.keys(attrs).length>64)throw Error('Invalid presentation element');
    if(inside&&tag==='svg'&&svg)throw Error('Nested SVG unsupported');
    if(tag==='svg'){
      if(typeof attrs.viewBox!=='string')throw Error('SVG coordinate system missing');
      const v=attrs.viewBox.trim().split(/[\s,]+/).map(Number);
      if(v.length!==4||!v.every(Number.isFinite)||v[2]<=0||v[3]<=0||v[2]>100000||v[3]>100000)throw Error('Invalid SVG coordinate system');
      scope={ids:new Set(),refs:[]};
    }
    for(const [key,val] of Object.entries(attrs)){
      if(inside){
        if(!safeAttr(key,val))throw Error('Unsafe SVG attribute');
        if(key==='id'){if(scope.ids.has(val))throw Error('Duplicate SVG ID');scope.ids.add(val);}
        if(key==='href')scope.refs.push(val.slice(1));else if(/^url\(#/.test(val))scope.refs.push(val.slice(5,-1));
      }else if(!safeHTMLAttr(tag,key,val))throw Error('Unsafe HTML attribute');
    }
    const result=[tag,attrs,children.map(child=>visit(child,depth+1,inside,scope))];
    if(tag==='svg'&&scope.refs.some(id=>!scope.ids.has(id)))throw Error('Unresolved SVG reference');
    return result;
  }
  const result={version:1,node:visit(value.node,0)};
  if(new TextEncoder().encode(JSON.stringify(result)).byteLength>ARTIFACT_MAX_BYTES)throw Error('Presentation byte budget exceeded');
  const text=normalizeAnchor(artifactText(result.node));
  if(anchors.some(a=>!text.includes(a)))throw Error('Presentation does not match source anchors');
  return result;
}
