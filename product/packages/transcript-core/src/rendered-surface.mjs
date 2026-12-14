import {validateArtifact,artifactText} from './presentation-artifact.mjs';

export const RENDERED_TEXT_LIMIT=24000,RENDERED_TAIL_BYTES=180*1024;
const blockTags=new Set('div p section pre ul ol li dl dt dd table thead tbody tfoot tr th td blockquote h1 h2 h3 h4 h5 h6 hr br figure figcaption svg'.split(' '));
export const renderedFooter=/(?:^|\n)\s*(?:ChatGPT は間違えることがあります。(?:重要な情報は確認してください。|ワークスペースのデータはモデルのトレーニングに使用されません。)|ChatGPT can make mistakes\. Check important info\.)\s*$/u;

function indexed(artifact){
  let raw='';
  function visit(node){
    const start=raw.length;
    if(typeof node==='string'){raw+=node;return {node,start,end:raw.length};}
    const [tag,attrs,children]=node,block=tag==='br'||(attrs['data-flow']?attrs['data-flow']==='block':blockTags.has(tag));
    if(block)raw+='\n';
    const contentStart=raw.length;
    // SVG is indivisible; its text is searchable without slicing geometry.
    if(tag==='svg'){
      raw+=artifactText(node);
      const contentEnd=raw.length;if(block)raw+='\n';
      return {node,start,end:raw.length,contentStart,contentEnd,atomic:true};
    }
    const mapped=children.map(visit),contentEnd=raw.length;
    if(block)raw+='\n';
    return {node,start,end:raw.length,contentStart,contentEnd,children:mapped};
  }
  const tree=visit(artifact.node);
  // Every output UTF-16 code unit remembers its original offset. Normalizing
  // whitespace never loses its relationship to the original semantic nodes.
  let text=raw,offsets=Array.from({length:raw.length},(_,i)=>i);
  function rewrite(pattern,replacement){
    let next='',map=[],at=0;
    for(const m of text.matchAll(pattern)){
      next+=text.slice(at,m.index)+replacement;
      for(let i=at;i<m.index;i++)map.push(offsets[i]);
      for(let i=0;i<replacement.length;i++)map.push(offsets[m.index+Math.min(i,m[0].length-1)]);
      at=m.index+m[0].length;
    }
    next+=text.slice(at);for(let i=at;i<offsets.length;i++)map.push(offsets[i]);text=next;offsets=map;
  }
  rewrite(/[ \t]+\n/g,'\n');rewrite(/\n{3,}/g,'\n\n');
  function clip(start,end){text=text.slice(start,end);offsets=offsets.slice(start,end);}
  const left=text.length-text.trimStart().length;clip(left,text.trimEnd().length);
  const disclaimer=renderedFooter.exec(text);if(disclaimer)clip(0,disclaimer.index);
  clip(0,text.trimEnd().length);
  return {text,offsets,tree};
}
export const renderedSurfaceText=artifact=>indexed(artifact).text;

export function validateRenderedTail(tail){
  if(!tail||typeof tail.text!=='string'||tail.text.length>RENDERED_TEXT_LIMIT||typeof tail.truncated!=='boolean')throw Error('Invalid rendered text tail');
  const clean={text:tail.text,truncated:tail.truncated};
  if(tail.presentation!==undefined){
    const presentation=validateArtifact(tail.presentation);
    if(renderedSurfaceText(presentation)!==tail.text)throw Error('Rendered text differs from presentation projection');
    clean.presentation=presentation;
  }
  if(new TextEncoder().encode(JSON.stringify(clean)).length>RENDERED_TAIL_BYTES)throw Error('Rendered tail exceeds byte budget');
  return clean;
}
function selectRange(tree,start,end){
  if(tree.end<=start||tree.start>=end)return null;
  if(typeof tree.node==='string')return tree.node.slice(Math.max(0,start-tree.start),Math.min(tree.node.length,end-tree.start));
  if(tree.atomic)return tree.contentStart>=start&&tree.contentEnd<=end?tree.node:null;
  const [tag,attrs]=tree.node,children=tree.children.map(c=>selectRange(c,start,end)).filter(c=>c!==null&&c!=='');
  if(!children.length&&!['br','hr'].includes(tag))return null;
  return [tag,attrs,children];
}
// A recovered excerpt must be an exact and unique substring of the observed
// text. Preserve the actual subtree; never guess Markdown from plain text.
export function createRenderedExcerptSelector(artifact){
  if(!artifact)return ()=>null;
  const {text,offsets,tree}=indexed(artifact);
  return (excerpt,offset)=>{
    if(!excerpt)return null;
    // The already matched prompt interval disambiguates repeated answer text.
    const start=offset??text.indexOf(excerpt);
    if(!Number.isSafeInteger(start)||start<0||text.slice(start,start+excerpt.length)!==excerpt||
      offset===undefined&&text.indexOf(excerpt,start+1)>=0)return null;
    const node=selectRange(tree,offsets[start],offsets[start+excerpt.length-1]+1);
    if(!node||typeof node==='string')return null;
    const result=validateArtifact({version:1,node});
    return renderedSurfaceText(result)===excerpt?result:null;
  };
}
export const renderedExcerptPresentation=(artifact,excerpt)=>createRenderedExcerptSelector(artifact)(excerpt);
