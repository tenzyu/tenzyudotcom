import {validateSnapshot} from '../../../packages/transcript-core/src/index.mjs';
const escape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function snapshotHtml(snapshot){
  validateSnapshot(snapshot);
  const path=ids=>ids.map(id=>{
    const m=snapshot.messages[id];
    return '<section><h2>'+escape(m.role)+'</h2>'+m.parts.map(p=>'<pre>'+escape(
      p.availability==='inline'?p.text:'['+p.kind+': '+p.text+']')+'</pre>').join('')+'</section>';
  }).join('');
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><title>'+
    escape(snapshot.title)+'</title><style>body{font:16px system-ui;max-width:70rem;margin:2rem auto;padding:1rem}pre{white-space:pre-wrap;overflow-wrap:anywhere}section{border-bottom:1px solid gray}</style></head><body><h1>'+
    escape(snapshot.title)+'</h1><p>Coverage: '+escape(snapshot.coverage.activePath)+'; freshness: '+escape(snapshot.capture.freshness)+'</p>'+
    path(snapshot.activePath)+snapshot.revisions.map(r=>'<details><summary>Revision '+escape(r.anchorMessageId)+' ('+escape(r.coverage)+')</summary>'+r.paths.map(path).join('')+'</details>').join('')+'</body></html>';
}
