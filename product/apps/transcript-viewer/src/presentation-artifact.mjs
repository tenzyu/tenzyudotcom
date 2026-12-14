import {validateArtifact,SVG_NS} from '../../../packages/transcript-core/src/presentation-artifact.mjs';
import {externalLink,codePanel,scrollTable} from './content-dom.mjs';
let serial=0;
export function renderPresentation(document,artifact,{bare=false}={}){
  const {node}=validateArtifact(artifact);
  const host=document.createElement('section');host.className=bare?'rendered-presentation':'presentation-artifact';
  const prefix='artifact-'+(++serial)+'-';let svgSerial=0;
  function render(n,svg=false,namespace=''){
    if(typeof n==='string')return document.createTextNode(n);
    const [tag,attrs,children]=n,inside=svg||tag==='svg';
    if(tag==='svg')namespace=prefix+(++svgSerial)+'-';
    if(!inside&&tag==='pre'&&children.length===1&&Array.isArray(children[0])&&children[0][0]==='code'&&children[0][2].every(c=>typeof c==='string'))return codePanel(document,children[0][2].join(''));
    const element=inside?document.createElementNS(SVG_NS,tag):tag==='a'?(externalLink(document,attrs.href)??document.createElement('span')):document.createElement(tag);
    for(const [key,raw] of Object.entries(attrs)){
      if(!inside&&key==='href')continue;
      if(!inside&&key.startsWith('data-')){
        if(key==='data-layout'&&raw.startsWith('grid-'))element.classList.add('rich-grid','rich-columns-'+raw.slice(5));
        else if(key==='data-layout')element.classList.add('rich-row');
        else if(key==='data-surface')element.classList.add('rich-card');
        else if(key==='data-size')element.classList.add('rendered-size-'+raw);
        else if(key==='data-weight')element.classList.add('rendered-strong');
        continue;
      }
      let value=raw;
      if(inside&&key==='id')value=namespace+raw;
      else if(inside&&key==='href')value='#'+namespace+raw.slice(1);
      else if(inside&&/^url\(#/.test(raw))value='url(#'+namespace+raw.slice(5);
      element.setAttribute(key,value);
    }
    if(tag==='svg'){element.classList.add('rich-diagram');element.removeAttribute('width');element.removeAttribute('height');}
    children.forEach(child=>element.append(render(child,inside,namespace)));
    return !inside&&tag==='table'?scrollTable(document,element):element;
  }
  host.append(render(node));return host;
}
