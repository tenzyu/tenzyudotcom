// Treat archived rich text as data, never executable JSX or HTML.
const layouts=new Map([['box','div'],['card','section'],['row','div'],['col','div'],['grid','div'],['grid-item','div'],['flow','div'],['flow-item','div'],['carousel','div'],['carousel-item','section'],['table','table'],['table-section','tbody'],['table-row','tr'],['table-cell','td'],['list','ul'],['list-item','li'],['blockquote','blockquote'],['title','strong'],['text','span'],['caption','small'],['badge','span'],['label','span'],['bold','strong'],['italic','em'],['underline','u'],['strikethrough','del'],['code','code'],['divider','hr'],['spacer','span'],['escape','span'],['pressable','div'],['button','span'],['popover','div'],['popover-trigger','span'],['popover-content','div'],['form','div']]);
const passive=new Set(['icon','favicon','math','checkbox','radio','radio-group','select','slider','segmented-control','input','textarea','date-picker','Entity','Link','Cite','FileCite','MemoryCite','FollowUp','AsyncImage','AsyncImageGroup','AsyncVideo','Chart','MapWidgetV2','FileNavList','WritingBlock','CodeBlock','AppBlock']);
const svgTags=new Set(['svg','g','rect','circle','ellipse','line','polyline','polygon','path','text','tspan','defs','linearGradient','radialGradient','stop','clipPath','title','desc']);
const svgAttrs=new Set('viewBox font-family font-style letter-spacing textLength lengthAdjust vector-effect width height x y x1 y1 x2 y2 cx cy r rx ry d points transform fill fill-opacity stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin opacity font-size font-weight text-anchor dominant-baseline offset stop-color stop-opacity gradientUnits gradientTransform preserveAspectRatio'.split(' '));
const names=new Set([...layouts.keys(),...passive,...svgTags]);
const quoteChar=c=>c==='"'||c==="'"||c==='\x60';
function readTag(source,start){
  const head=/^<(\/?)([A-Za-z][\w-]*)(?=[\s/>])/.exec(source.slice(start));
  if(!head||!names.has(head[2]))return null;
  let quote='',brace=0,i=start+head[0].length;
  for(;i<source.length&&i-start<=65536;i++){
    const ch=source[i];
    if(quote){if(ch==='\\'){i++;continue;}if(ch===quote)quote='';continue;}
    if(quoteChar(ch)){quote=ch;continue;}
    if(ch==='{'){brace++;continue;}
    if(ch==='}'){if(--brace<0)return null;continue;}
    if(ch==='>'&&!brace){
      const raw=source.slice(start+head[0].length,i),self=/\/\s*$/.test(raw);
      return {name:head[2],close:!!head[1],self,end:i+1,raw:raw.replace(/\/\s*$/,'')};
    }
  }
  return null;
}
function literal(raw){
  const s=raw.trim();
  if(s.startsWith('"')&&s.endsWith('"')){try{return JSON.parse(s);}catch{return undefined;}}
  if(s.startsWith("'")&&s.endsWith("'"))return s.slice(1,-1);
  if(s.startsWith('{')&&s.endsWith('}')){try{return JSON.parse(s.slice(1,-1));}catch{return undefined;}}
  if(/^-?\d+(?:\.\d+)?$/.test(s))return Number(s);
  return /^[\w.-]+$/.test(s)?s:undefined;
}
function attributes(raw){
  const attrs=Object.create(null);let i=0,unresolved=false;
  while(i<raw.length){
    const m=/^\s*([A-Za-z][\w-]*)\s*(?:=\s*)?/.exec(raw.slice(i));if(!m)break;
    i+=m[0].length;
    if(!m[0].includes('=')){attrs[m[1]]=true;continue;}
    const start=i,ch=raw[i];
    if(ch==='"'||ch==="'"){i++;while(i<raw.length&&raw[i]!==ch){if(raw[i]==='\\')i++;i++;}i++;}
    else if(ch==='{'){let depth=1,q='';i++;while(i<raw.length&&depth){const c=raw[i++];if(q){if(c==='\\')i++;else if(c===q)q='';}else if(quoteChar(c))q=c;else if(c==='{')depth++;else if(c==='}')depth--;}}
    else{while(i<raw.length&&!/\s/.test(raw[i]))i++;}
    const value=literal(raw.slice(start,i));if(value!==undefined)attrs[m[1]]=value;else unresolved=true;
  }
  return {attrs,unresolved};
}
function codeEnd(s,i){
  if(s[i]!=='\x60'&&s[i]!=='~')return -1;
  const ch=s[i];let j=i;while(s[j]===ch)j++;
  const marker=s.slice(i,j);
  if(ch==='~'&&marker.length<3)return -1;
  if(marker.length>=3&&(i===0||/^ {0,3}$/.test(s.slice(s.lastIndexOf('\n',i-1)+1,i)))){
    const re=new RegExp('^ {0,3}'+ch+'{'+marker.length+',}[ \\t]*$','gm');re.lastIndex=s.indexOf('\n',j)+1;
    if(!re.lastIndex)return s.length;
    const end=re.exec(s);return end?end.index+end[0].length:s.length;
  }
  if(ch!=='\x60')return -1;
  const end=s.indexOf(marker,j);return end<0?-1:end+marker.length;
}
function parse(source){
  const root={children:[]},stack=[root];let start=0,i=0,count=0,found=false;
  const append=end=>{if(end>start)stack.at(-1).children.push(source.slice(start,end));};
  while(i<source.length){
    const code=codeEnd(source,i);if(code>=0){i=code;continue;}
    if(source[i]!=='<'){i++;continue;}
    const tag=readTag(source,i);if(!tag){i++;continue;}
    if(tag.close&&stack.at(-1).name!==tag.name){i=tag.end;continue;}
    if(tag.close){append(i);stack.pop();start=i=tag.end;found=true;continue;}
    if(!tag.self&&!source.includes('</'+tag.name+'>',tag.end)){i=tag.end;continue;}
    if(++count>4096||stack.length>40)throw Error('Rich content exceeds render budget');
    append(i);
    const node={name:tag.name,...attributes(tag.raw),children:[]};
    stack.at(-1).children.push(node);found=true;
    if(!tag.self){
      if(['WritingBlock','CodeBlock','AppBlock','escape'].includes(tag.name)){
        const close='</'+tag.name+'>',end=source.indexOf(close,tag.end);
        node.children.push(source.slice(tag.end,end));start=i=end+close.length;continue;
      }
      stack.push(node);
    }
    start=i=tag.end;
  }
  append(source.length);
  if(stack.length!==1)throw Error('Incomplete rich content');
  return found?root.children:null;
}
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
export function renderRichMarkdown(document,source,markdown){
  const tree=parse(source);
  if(!tree)return markdown(document,source);
  const fragment=document.createDocumentFragment();
  for(const node of tree)fragment.append(renderNode(document,node,markdown));
  return fragment;
}
