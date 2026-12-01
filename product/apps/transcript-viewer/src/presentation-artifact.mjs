import {validateArtifact,SVG_NS} from '../../../packages/transcript-core/src/presentation-artifact.mjs';
let serial=0;
export function renderPresentation(document,artifact){
  const {node}=validateArtifact(artifact);
  const host=document.createElement('section');host.className='presentation-artifact';
  const prefix='artifact-'+(++serial)+'-';let svgSerial=0;
  function render(n,svg=false,namespace=''){
    if(typeof n==='string')return document.createTextNode(n);
    const [tag,attrs,children]=n,inside=svg||tag==='svg';
    if(tag==='svg')namespace=prefix+(++svgSerial)+'-';
    const element=inside?document.createElementNS(SVG_NS,tag):document.createElement(tag);
    for(const [key,raw] of Object.entries(attrs)){
      let value=raw;
      if(inside&&key==='id')value=namespace+raw;
      else if(inside&&key==='href')value='#'+namespace+raw.slice(1);
      else if(inside&&/^url\(#/.test(raw))value='url(#'+namespace+raw.slice(5);
      element.setAttribute(key,value);
    }
    if(tag==='svg'){element.classList.add('rich-diagram');element.removeAttribute('width');element.removeAttribute('height');}
    children.forEach(child=>element.append(render(child,inside,namespace)));
    return element;
  }
  host.append(render(node));return host;
}
