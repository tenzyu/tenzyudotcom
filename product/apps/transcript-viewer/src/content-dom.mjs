// Archived text is untrusted. Links are navigation only, never resource loads.
export function webURL(value){
  if(typeof value!=='string'||value.length>8192||!/^(?:https?):\/\//i.test(value)||/[\u0000-\u0020\u007f\\]/u.test(value))return null;
  try{const url=new URL(value);return ['https:','http:'].includes(url.protocol)&&url.hostname&&!url.username&&!url.password?url.href:null;}catch{return null;}
}
export function externalLink(document,value){
  const href=webURL(value);if(!href)return null;
  const anchor=document.createElement('a');
  anchor.href=href;anchor.target='_blank';anchor.rel='noopener noreferrer';anchor.referrerPolicy='no-referrer';
  anchor.className='reference';anchor.title=href;
  return anchor;
}
export function copyControl(document,text,label='Copy'){
  const button=document.createElement('button');
  button.type='button';button.className='content-copy';button.textContent=label;
  const status=document.createElement('span');status.className='sr-only';status.setAttribute('role','status');
  let timer;
  button.addEventListener('click',async()=>{
    clearTimeout(timer);
    try{await document.defaultView.navigator.clipboard.writeText(text);button.textContent='Copied';status.textContent='Copied to clipboard';}
    catch{button.textContent='Copy failed';status.textContent='Clipboard unavailable; select and copy the text.';}
    if(button.isConnected)timer=setTimeout(()=>{button.textContent=label;status.textContent='';},2000);
  });
  const fragment=document.createDocumentFragment();fragment.append(button,status);return fragment;
}
export function codePanel(document,text,language=''){
  const panel=document.createElement('section');panel.className='code-panel';
  const head=document.createElement('div');head.className='content-panel-head';
  const label=document.createElement('span');label.textContent=language||'Code';
  head.append(label,copyControl(document,text));
  const pre=document.createElement('pre'),code=document.createElement('code');
  code.textContent=text;pre.append(code);pre.tabIndex=0;
  panel.append(head,pre);return panel;
}
export function scrollTable(document,table){
  const frame=document.createElement('div');frame.className='table-scroll';frame.tabIndex=0;
  frame.setAttribute('role','region');frame.setAttribute('aria-label','Scrollable table');frame.append(table);return frame;
}
