import {validateSnapshot} from '../transcript-core/index.mjs';
export function conversationId(url){
  let u;
  try{u=new URL(url);}catch{return null;}
  if(u.origin!=='https://chatgpt.com')return null;
  return /^\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/.exec(u.pathname)?.[1]??null;
}
export function visibleSnapshot({conversationId,title,rows,id,exportedAt}){
  if(!Array.isArray(rows)||!rows.length)throw new Error('No visible messages');
  const messages={},activePath=[],seen=new Set();
  for(const row of rows){
    if(typeof row.id!=='string'||!row.id||seen.has(row.id)||!['user','assistant'].includes(row.role)||typeof row.text!=='string')
      throw new Error('Invalid or duplicate visible message identity');
    seen.add(row.id);
    const key='m'+activePath.length;
    activePath.push(key);
    messages[key]={providerId:row.id,role:row.role,createdAt:null,parentProviderId:null,hasVersions:false,
      parts:[{kind:'markdown',text:row.text,language:null,availability:'inline'}]};
  }
  return validateSnapshot({schemaVersion:1,id,source:{provider:'chatgpt',conversationId},title,
    createdAt:null,updatedAt:null,exportedAt,capture:{method:'visible-dom',freshness:'unverified',rawRecordCount:rows.length},
    coverage:{activePath:'partial',revisions:'not-loaded',assets:'unavailable'},messages,activePath,revisions:[]});
}
const escapeHtml=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function snapshotHtml(snapshot){
  validateSnapshot(snapshot);
  const render=path=>path.map(id=>{
    const m=snapshot.messages[id];
    return '<section><h2>'+escapeHtml(m.role)+'</h2>'+m.parts.map(p=>
      '<pre>'+escapeHtml(p.availability==='inline'?p.text:'['+p.kind+': '+p.text+']')+'</pre>').join('')+'</section>';
  }).join('');
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><title>'+
    escapeHtml(snapshot.title)+'</title><style>body{font:16px system-ui;max-width:70rem;margin:2rem auto;padding:1rem}pre{white-space:pre-wrap;overflow-wrap:anywhere}section{border-bottom:1px solid gray}</style><h1>'+
    escapeHtml(snapshot.title)+'</h1><p>Coverage: '+escapeHtml(snapshot.coverage.activePath)+'; freshness: '+escapeHtml(snapshot.capture.freshness)+'</p>'+
    render(snapshot.activePath)+snapshot.revisions.map(r=>'<details><summary>Revision '+escapeHtml(r.anchorMessageId)+' ('+escapeHtml(r.coverage)+')</summary>'+
      r.paths.map(render).join('')+'</details>').join('')+'</html>';
}
