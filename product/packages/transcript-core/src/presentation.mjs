// A presentation frame is a bounded, inert view of the browser's rendered DOM.
// It is not a message observation and cannot establish message identity.
export const SURFACE_BYTES=192*1024,SURFACE_NODES=1600,SURFACE_DEPTH=48;
export const HTML_TAGS=new Set('div span p section article main h1 h2 h3 h4 h5 h6 strong b em i u s del small pre code blockquote ul ol li dl dt dd table thead tbody tfoot tr th td hr br figure figcaption'.split(' '));
export const SVG_TAGS=new Set('svg g rect circle ellipse line polyline polygon path text tspan defs linearGradient radialGradient stop clipPath mask title desc use'.split(' '));
export const SVG_NS='http://www.w3.org/2000/svg';
export const SVG_ATTRS=new Set('id viewBox preserveAspectRatio width height x y x1 y1 x2 y2 cx cy r rx ry d points transform fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset opacity font-family font-size font-weight font-style text-anchor dominant-baseline alignment-baseline letter-spacing textLength lengthAdjust offset stop-color stop-opacity gradientUnits gradientTransform spreadMethod clip-path clip-rule clipPathUnits mask maskUnits maskContentUnits vector-effect href'.split(' '));
export const STYLE_KEYS=new Set('display color background-color font-family font-size font-weight font-style line-height letter-spacing text-align text-decoration-line white-space overflow-wrap word-break flex-direction flex-wrap flex-grow flex-shrink align-items align-self justify-content grid-template-columns grid-template-rows column-gap row-gap padding-top padding-right padding-bottom padding-left margin-top margin-right margin-bottom margin-left border-top-width border-right-width border-bottom-width border-left-width border-top-style border-right-style border-bottom-style border-left-style border-top-color border-right-color border-bottom-color border-left-color border-radius opacity'.split(' '));
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const safeId=x=>/^[A-Za-z0-9_.:-]{1,128}$/.test(x);
export function safeStyle(key,value){
  return STYLE_KEYS.has(key)&&typeof value==='string'&&value.length<=256&&!/[\u0000-\u001f<>{};@\\]|url\s*\(|expression\s*\(|javascript:|data:/i.test(value);
}
export function safeSvgAttr(key,value){
  if(!SVG_ATTRS.has(key)||typeof value!=='string'||value.length>16384||/[\u0000-\u001f<>;\\]/.test(value))return false;
  if(key==='id')return safeId(value);
  if(key==='href')return /^#[A-Za-z0-9_.:-]{1,128}$/.test(value);
  if(/url\s*\(/i.test(value))return /^url\(#[A-Za-z0-9_.:-]{1,128}\)$/.test(value)&&['fill','stroke','clip-path','mask'].includes(key);
  return !/javascript:|data:|https?:|@import/i.test(value);
}
export function validateSurface(surface){
  if(!object(surface)||surface.version!==1||typeof surface.truncated!=='boolean'||!Array.isArray(surface.nodes)||surface.nodes.length>128)throw Error('Invalid presentation frame');
  let count=0;
  function node(value,depth,svg=false){
    if(++count>SURFACE_NODES||depth>SURFACE_DEPTH)throw Error('Presentation tree budget exceeded');
    if(typeof value==='string'){if(value.length>16000)throw Error('Presentation text budget exceeded');return value;}
    if(!Array.isArray(value)||value.length!==4)throw Error('Invalid presentation node');
    const [tag,attrs,style,children]=value,inside=svg||tag==='svg';
    if(typeof tag!=='string'||!(inside?SVG_TAGS:HTML_TAGS).has(tag)||!object(attrs)||!object(style)||!Array.isArray(children))throw Error('Invalid presentation element');
    if(Object.keys(attrs).length>64||Object.keys(style).length>STYLE_KEYS.size)throw Error('Invalid presentation attributes');
    for(const [key,val] of Object.entries(attrs)){
      if(inside?!safeSvgAttr(key,val):!(['colspan','rowspan'].includes(key)&&typeof val==='string'&&/^[1-9][0-9]?$/.test(val)))throw Error('Unsafe presentation attribute');
    }
    for(const [key,val] of Object.entries(style))if(!safeStyle(key,val))throw Error('Unsafe presentation style');
    return [tag,attrs,style,children.map(child=>node(child,depth+1,inside))];
  }
  const result={version:1,truncated:surface.truncated,nodes:surface.nodes.map(n=>node(n,0))};
  if(new TextEncoder().encode(JSON.stringify(result)).byteLength>SURFACE_BYTES)throw Error('Presentation byte budget exceeded');
  return result;
}
