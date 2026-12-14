import {captureHTMLShape,captureArtifact,visible,excluded} from './presentation-collector.mjs';
import {artifactText,ARTIFACT_MAX_NODES} from '../../../packages/transcript-core/src/presentation-artifact.mjs';
import {renderedSurfaceText,validateRenderedTail,RENDERED_TEXT_LIMIT,RENDERED_TAIL_BYTES} from '../../../packages/transcript-core/src/rendered-surface.mjs';

export function captureRenderedTail(document){
  const roots=[...document.querySelectorAll('main,[role="main"]')].filter(n=>!n.parentElement?.closest('main,[role="main"]'));
  if(roots.length!==1)return null;
  const root=roots[0],win=document.defaultView;
  const editors=[...document.querySelectorAll('textarea,[contenteditable]:not([contenteditable="false"]),[role="textbox"]')].filter(el=>el.getClientRects().length&&!el.closest('[hidden],[aria-hidden="true"]')&&win.getComputedStyle(el).visibility==='visible');
  const innermost=editors.filter(el=>!editors.some(other=>el!==other&&el.contains(other)));
  const editor=innermost.length===1?innermost[0]:null;
  return captureRenderedSurface(root,{editor});
}

// The same DOM content model is available to the unbound tail and identified
// rendered previews. The observation boundary, not its representation, varies.
export function captureRenderedSurface(root,{editor=null,maxText=RENDERED_TEXT_LIMIT,maxBytes=RENDERED_TAIL_BYTES}={}){
  const win=root.ownerDocument.defaultView;
  let remaining=maxText,visited=0,count=0,truncated=false;
  function visit(node,depth){
    if(remaining<=0||++visited>20000||count>=ARTIFACT_MAX_NODES-1||depth>46){truncated=true;return null;}
    if(editor&&node!==editor&&!node.contains(editor)&&(editor.compareDocumentPosition(node)&4))return null;
    if(node.nodeType===3){
      const text=node.nodeValue??'';if(!text)return null;
      if(text.length>remaining)truncated=true;
      const value=text.slice(-remaining);remaining-=value.length;count++;return value;
    }
    if(node.nodeType!==1)return null;
    const el=node,tag=el.localName.toLowerCase(),cs=win.getComputedStyle(el);
    if(excluded(el)||!visible(el,cs)||tag==='img')return null;
    const rect=el.getBoundingClientRect();
    if(cs.display!=='contents'&&rect.width<=1&&rect.height<=1&&cs.overflow==='hidden')return null;
    if(tag==='svg'){
      if(rect.width<40||rect.height<25)return null;
      try{
        const result=captureArtifact(el,[]).node;
        function nodes(n){return typeof n==='string'?1:1+n[2].reduce((sum,c)=>sum+nodes(c),0);}
        const n=nodes(result),length=artifactText(result).length;
        if(count+n>=ARTIFACT_MAX_NODES-1||length>remaining){truncated=true;return null;}
        count+=n;remaining-=length;return result;
      }catch{return null;}
    }
    const [out,attrs]=captureHTMLShape(el,cs),children=[];
    count++;
    for(let i=el.childNodes.length-1;i>=0;i--){
      if(remaining<=0||visited>=20000||count>=ARTIFACT_MAX_NODES-1){truncated=true;break;}
      const child=visit(el.childNodes[i],depth+1);if(child!==null)children.push(child);
    }
    if(!children.length&&!['hr','br'].includes(out))return null;
    return [out,attrs,children.reverse()];
  }
  let node=visit(root,0);if(!node)return null;
  // Prune the oldest branches when the text/transport budget is reached.
  // Never silently replace a structured observation with lossy plain text.
  function prune(n){
    if(typeof n==='string')return n.length>1?n.slice(Math.ceil(n.length/2)):null;
    if(n[0]==='svg')return null;
    const children=n[2];if(!children.length)return null;
    if(children.length>1)return [n[0],n[1],children.slice(Math.max(1,Math.floor(children.length/4)))];
    const child=prune(children[0]);return child===null?null:[n[0],n[1],[child]];
  }
  const encoder=new TextEncoder();
  while(node&&typeof node!=='string'){
    const presentation={version:1,node},text=renderedSurfaceText(presentation);
    if(!text)return null;
    const result={text,truncated,presentation};
    if(text.length<=maxText&&encoder.encode(JSON.stringify(result)).length<=maxBytes)
      return validateRenderedTail(result);
    node=prune(node);truncated=true;
  }
  return null;
}
export function createTailReader(document){
  let root=null,scope=null,cache=null,dirty=true,last=0,observer=null;
  return id=>{
    const next=document.querySelector('main,[role="main"]');
    if(next!==root||scope!==id){observer?.disconnect();root=next;scope=id;cache=null;dirty=true;
      if(root){observer=new document.defaultView.MutationObserver(()=>{dirty=true;});observer.observe(root,{subtree:true,childList:true,characterData:true,attributes:true});}}
    if(dirty||Date.now()-last>=3000){dirty=false;last=Date.now();cache=captureRenderedTail(document);}
    return cache;
  };
}
