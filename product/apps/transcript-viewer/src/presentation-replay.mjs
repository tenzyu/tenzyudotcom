import {validateSurface,SVG_NS} from '../../../packages/transcript-core/src/presentation.mjs';
export function replaySurface(document,surface){
  const value=validateSurface(surface),fragment=document.createDocumentFragment();
  let serial=0;
  const prefix='presentation-'+Math.random().toString(36).slice(2)+'-';
  function render(node,svg=false,namespace=''){
    if(typeof node==='string')return document.createTextNode(node);
    const [tag,attrs,style,children]=node,inside=svg||tag==='svg';
    if(tag==='svg')namespace=prefix+(++serial)+'-';
    const el=inside?document.createElementNS(SVG_NS,tag):document.createElement(tag);
    for(const [key,raw] of Object.entries(attrs)){
      let value=raw;
      if(inside&&key==='id')value=namespace+raw;
      else if(inside&&key==='href')value='#'+namespace+raw.slice(1);
      else if(inside&&/^url\(#/.test(raw))value='url(#'+namespace+raw.slice(5);
      el.setAttribute(key,value);
    }
    for(const [key,value] of Object.entries(style))el.style.setProperty(key,value);
    if(tag==='svg'){el.classList.add('surface-diagram');el.setAttribute('preserveAspectRatio',attrs.preserveAspectRatio??'xMidYMid meet');}
    for(const child of children)el.append(render(child,inside,namespace));
    return el;
  }
  for(const node of value.nodes)fragment.append(render(node));
  return fragment;
}
