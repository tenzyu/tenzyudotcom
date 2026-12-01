// The source page owns layout. Only visible text is observed here; no styles,
// markup, provider IDs, role inference, form values or hidden content are copied.
const omit=new Set('script style link meta iframe object embed canvas svg video audio input textarea select option form button nav aside header footer template noscript details dialog'.split(' '));
const roles=new Set('navigation banner contentinfo dialog textbox button menu toolbar search complementary'.split(' '));
export function captureRenderedTail(document){
  const roots=[...document.querySelectorAll('main,[role="main"]')].filter(n=>!n.parentElement?.closest('main,[role="main"]'));
  if(roots.length!==1)return null;
  const root=roots[0],parts=[];let remaining=24000,visited=0,truncated=false;
  // A rendered composer is an end boundary, not conversation content. Ignore
  // everything that follows it in DOM order, including app disclaimer text.
  const editors=[...document.querySelectorAll('textarea,[contenteditable]:not([contenteditable="false"]),[role="textbox"]')].filter(el=>el.getClientRects().length&&!el.closest('[hidden],[aria-hidden="true"]')&&document.defaultView.getComputedStyle(el).visibility==='visible');
  const innermost=editors.filter(el=>!editors.some(other=>el!==other&&el.contains(other)));
  const editor=innermost.length===1?innermost[0]:null;
  function visit(node,depth){
    if(remaining<=0||++visited>20000||depth>80){truncated=true;return;}
    if(editor&&node!==editor&&!node.contains(editor)&&(editor.compareDocumentPosition(node)&4))return;
    if(node.nodeType===3){
      const text=node.nodeValue??'';
      if(text.length>remaining)truncated=true;
      const value=text.slice(-remaining);remaining-=value.length;parts.push(value);return;
    }
    if(node.nodeType!==1)return;
    const el=node,tag=el.localName.toLowerCase();
    if(omit.has(tag)||roles.has(el.getAttribute('role'))||el.hidden||el.getAttribute('aria-hidden')==='true'||el.hasAttribute('contenteditable'))return;
    const style=document.defaultView.getComputedStyle(el);
    if(style.display==='none'||style.visibility!=='visible'||style.opacity==='0'||style.contentVisibility==='hidden')return;
    const rect=el.getBoundingClientRect();
    if(style.display!=='contents'&&rect.width<=1&&rect.height<=1&&style.overflow==='hidden')return;
    const block=!['inline','contents'].includes(style.display)||tag==='br';
    if(block)parts.push('\n');
    for(let i=el.childNodes.length-1;i>=0;i--){if(remaining<=0||visited>20000){truncated=true;break;}visit(el.childNodes[i],depth+1);}
    if(block)parts.push('\n');
  }
  visit(root,0);
  const text=parts.reverse().join('').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim().slice(-24000).replace(/(?:^|\n)\s*(?:ChatGPT は間違えることがあります。重要な情報は確認してください。|ChatGPT can make mistakes\. Check important info\.)\s*$/u,'').trim();
  return text?{text,truncated}:null;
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
