import {layouts,passive,svgTags,svgAttrs,parse} from '../../../packages/transcript-core/src/rich-source.mjs';
import {renderPresentation} from './presentation-artifact.mjs';
const svgns='http://www.w3.org/2000/svg';
const color=v=>/^(?:#[0-9a-f]{3,8}|[a-zA-Z]{1,24}|rgba?\([\d., %]+\))$/i.test(v);
function svgIsResolved(node){
  if(typeof node==='string')return !/[{}]|<\/?[A-Za-z]/.test(node);
  if(!svgTags.has(node.name)||node.unresolved)return false;
  return node.children.every(svgIsResolved);
}
function renderSvg(document,node){
  if(typeof node==='string')return document.createTextNode(node.trim());
  if(!svgTags.has(node.name))return document.createDocumentFragment();
  const element=document.createElementNS(svgns,node.name);
  for(const [key,value] of Object.entries(node.attrs)){
    const attr=svgAttrs.has(key)?key:key.replace(/[A-Z]/g,x=>'-'+x.toLowerCase());
    if(!svgAttrs.has(attr)||typeof value!=='number'&&typeof value!=='string')continue;
    const s=String(value);
    if(s.length>8192||/url\s*\(|javascript:|data:|[<>]/i.test(s))continue;
    if(['fill','stroke','stop-color'].includes(attr)&&!color(s))continue;
    element.setAttribute(attr,s);
  }
  if(node.name==='svg'){element.classList.add('rich-diagram');if(!element.hasAttribute('viewBox')){const w=Number(node.attrs.width),h=Number(node.attrs.height);if(w>0&&h>0)element.setAttribute('viewBox','0 0 '+w+' '+h);}if(element.hasAttribute('viewBox')){element.removeAttribute('width');element.removeAttribute('height');}}
  for(const child of node.children)element.append(renderSvg(document,child));
  return element;
}
function textValue(attrs,...keys){for(const k of keys)if(typeof attrs[k]==='string'&&attrs[k])return attrs[k];return '';}
function placeholder(document,label){const e=document.createElement('span');e.className='rich-placeholder';e.textContent=label;return e;}
function renderChart(document,attrs){
  const chart=attrs.content;
  if(!chart||!Array.isArray(chart.data)||!Array.isArray(chart.series))return placeholder(document,'Chart requires original view');
  const keys=chart.series.map(s=>s?.dataKey).filter(k=>typeof k==='string').slice(0,12);
  const x=typeof chart.xKey==='string'?chart.xKey:chart.nameKey;
  if(typeof x!=='string'||!keys.length||chart.data.length>1000)return placeholder(document,'Chart requires original view');
  const table=document.createElement('table');table.className='rich-chart-data';
  const head=table.createTHead().insertRow();
  for(const label of [x,...keys]){const th=document.createElement('th');th.textContent=label;head.append(th);}
  const body=table.createTBody();
  for(const row of chart.data){const tr=body.insertRow();for(const k of [x,...keys]){const v=row?.[k];tr.insertCell().textContent=typeof v==='string'||typeof v==='number'?String(v):'';}}
  return table;
}
function renderNode(document,node,markdown){
  if(typeof node==='string')return markdown(document,node);
  const {name,attrs,children}=node;
  if(name==='svg')return svgIsResolved(node)?renderSvg(document,node):placeholder(document,'Diagram requires its resolved source view; incomplete geometry is not rendered.');
  if(name==='escape')return document.createTextNode(children.join(''));
  if(name==='icon')return document.createDocumentFragment();
  if(name==='Entity'||name==='Link'||name==='FollowUp')return document.createTextNode(textValue(attrs,'value','title')||children.filter(c=>typeof c==='string').join(''));
  if(name==='Cite'||name==='FileCite'||name==='MemoryCite')return placeholder(document,'Source reference');
  if(name==='math')return document.createTextNode(textValue(attrs,'value')||'Formula');
  if(name==='AsyncImage'||name==='AsyncImageGroup'||name==='AsyncVideo')return placeholder(document,textValue(attrs,'alt')||'Archived media unavailable');
  if(name==='Chart')return renderChart(document,attrs);
  if(['MapWidgetV2','AppBlock'].includes(name))return placeholder(document,name==='MapWidgetV2'?'Map requires original view':'Interactive view unavailable offline');
  if(name==='WritingBlock'||name==='CodeBlock'){
    const e=document.createElement(name==='CodeBlock'?'pre':'section');e.className='rich-card';
    const text=children.join('');if(name==='CodeBlock')e.textContent=text;else e.append(markdown(document,text));return e;
  }
  if(passive.has(name)&&!layouts.has(name))return placeholder(document,textValue(attrs,'label','placeholder','value')||'Archived control');
  const tag=layouts.get(name);if(!tag)return placeholder(document,'Unsupported rich content');
  const el=document.createElement(tag);el.classList.add('rich-'+name);
  if(name==='grid'){
    const columns=Number(attrs.columns);el.classList.add('rich-columns-'+(Number.isInteger(columns)?Math.max(1,Math.min(4,columns)):2));
  }
  if(name==='table-cell'){const cols=Number(attrs.colSpan);if(Number.isInteger(cols)&&cols>0&&cols<=12)el.colSpan=cols;}
  if(name==='button'){el.setAttribute('aria-disabled','true');if(!children.length)el.textContent=textValue(attrs,'label');}
  if(name==='row'||name==='col'||name==='box'){if(attrs.border&&attrs.border!=='none')el.classList.add('rich-bordered');}
  for(const child of children){
    if(typeof child==='string'&&['span','strong','small','em','u','del','code'].includes(tag)){
      const fragment=markdown(document,child);for(const p of [...fragment.childNodes]){if(p.nodeName==='P')el.append(...p.childNodes);else el.append(p);}
    }else el.append(renderNode(document,child,markdown));
  }
  return el;
}
function dynamicBody(node){
  if(typeof node==='string')return /\{(?:[#/:][\w]+|\s*[A-Za-z_$][\w$]*\.[\w$]+)\b/.test(node);
  if(['svg','CodeBlock','WritingBlock','AppBlock','escape','code'].includes(node.name))return false;
  return node.children.some(dynamicBody);
}
export function renderRichMarkdown(document,source,markdown,artifacts=new Map()){
  const tree=parse(source);
  if(!tree)return markdown(document,source);
  const fragment=document.createDocumentFragment();
  for(const [index,node] of tree.entries()){
    if(artifacts.has(index)){fragment.append(renderPresentation(document,artifacts.get(index)));continue;}
    if(typeof node!=='string'&&dynamicBody(node)){fragment.append(placeholder(document,'Rendered presentation not archived. Open the original conversation to capture it.'));continue;}
    fragment.append(renderNode(document,node,markdown));
  }
  return fragment;
}
