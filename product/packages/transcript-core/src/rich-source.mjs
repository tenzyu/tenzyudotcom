// Treat archived rich text as data, never executable JSX or HTML.
export const layouts=new Map([['box','div'],['card','section'],['row','div'],['col','div'],['grid','div'],['grid-item','div'],['flow','div'],['flow-item','div'],['carousel','div'],['carousel-item','section'],['table','table'],['table-section','tbody'],['table-row','tr'],['table-cell','td'],['list','ul'],['list-item','li'],['blockquote','blockquote'],['title','strong'],['text','span'],['caption','small'],['badge','span'],['label','span'],['bold','strong'],['italic','em'],['underline','u'],['strikethrough','del'],['code','code'],['divider','hr'],['spacer','span'],['escape','span'],['pressable','div'],['button','span'],['popover','div'],['popover-trigger','span'],['popover-content','div'],['form','div']]);
export const passive=new Set(['icon','favicon','math','checkbox','radio','radio-group','select','slider','segmented-control','input','textarea','date-picker','Entity','Link','Cite','FileCite','MemoryCite','FollowUp','AsyncImage','AsyncImageGroup','AsyncVideo','Chart','MapWidgetV2','FileNavList','WritingBlock','CodeBlock','AppBlock']);
export const svgTags=new Set(['svg','g','rect','circle','ellipse','line','polyline','polygon','path','text','tspan','defs','linearGradient','radialGradient','stop','clipPath','title','desc']);
export const svgAttrs=new Set('viewBox font-family font-style letter-spacing textLength lengthAdjust vector-effect width height x y x1 y1 x2 y2 cx cy r rx ry d points transform fill fill-opacity stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin opacity font-size font-weight text-anchor dominant-baseline offset stop-color stop-opacity gradientUnits gradientTransform preserveAspectRatio'.split(' '));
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
export function parse(source){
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

const eligible=new Set(['card','box','grid','row','col','flow','table','list','svg','carousel']);
export const normalizeAnchor=s=>s.replace(/\s+/gu,' ').trim();
function anchors(node){
  const values=[];
  function visit(n){
    if(typeof n==='string'){
      for(const line of n.split('\n')){
        if(/[{}<>]/.test(line))continue;
        const t=normalizeAnchor(line.replace(/[*_\x60]/g,''));
        if(t.length>=5&&t.length<=180&&/[\p{L}\p{N}]/u.test(t))values.push(t);
      }
      return;
    }
    if(['CodeBlock','AppBlock','escape'].includes(n.name))return;
    n.children.forEach(visit);
  }
  visit(node);
  return [...new Set(values)].filter(x=>!values.some(y=>y!==x&&y.includes(x))).slice(0,24);
}
export function artifactBlocks(text){
  if(typeof text!=='string'||text.length>2*1024*1024||!text.includes('<'))return [];
  let tree;try{tree=parse(text);}catch{return [];}
  return (tree??[]).flatMap((node,index)=>{
    if(typeof node==='string'||!eligible.has(node.name))return [];
    const evidence=anchors(node);
    return evidence.length>=3?[{index,anchors:evidence}]:[];
  }).slice(0,16);
}
