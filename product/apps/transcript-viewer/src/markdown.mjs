import {renderRichMarkdown} from './rich-markdown.mjs';
import {externalLink,codePanel,scrollTable} from './content-dom.mjs';
import {unified} from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import {toHast} from 'mdast-util-to-hast';
const parser=unified().use(remarkParse).use(remarkGfm);
const tags=new Set('p h1 h2 h3 h4 h5 h6 strong em del ul ol li blockquote pre code hr br table thead tbody tr th td sup section span input'.split(' '));
function renderPlainMarkdown(document,source){
  const tree=toHast(parser.parse(source),{allowDangerousHtml:true});
  function render(node){
    if(node.type==='text'||node.type==='raw')return document.createTextNode(node.value);
    const fragment=document.createDocumentFragment();
    if(node.type==='root'){for(const child of node.children)fragment.append(render(child));return fragment;}
    if(node.type!=='element')return fragment;
    if(node.tagName==='img')return document.createTextNode('[Image: '+(node.properties.alt||'unavailable')+']');
    if(node.tagName==='a'){
      const link=externalLink(document,node.properties.href),el=link??document.createElement('span');
      if(!link){el.className='unavailable-link';el.title='Destination unavailable or unsupported';}
      for(const child of node.children??[])el.append(render(child));return el;
    }
    if(node.tagName==='pre'&&node.children?.[0]?.tagName==='code'){
      const code=node.children[0],language=code.properties?.className?.find?.(x=>x.startsWith('language-'))?.slice(9)??'';
      const text=code.children.map(n=>n.value??'').join('');return codePanel(document,text,language);
    }
    const tag=node.tagName;
    if(!tags.has(tag))return document.createTextNode('[Unsupported element: '+tag+']');
    const el=document.createElement(tag);
    if(tag==='input'){el.type='checkbox';el.checked=!!node.properties.checked;el.disabled=true;}
    if(tag==='ol'&&Number.isSafeInteger(node.properties.start))el.start=node.properties.start;
    for(const child of node.children??[])el.append(render(child));
    return tag==='table'?scrollTable(document,el):el;
  }
  return render(tree);
}

export function renderMarkdown(document,source,artifacts,sourceURL=null){return renderRichMarkdown(document,source,renderPlainMarkdown,artifacts,sourceURL);}
