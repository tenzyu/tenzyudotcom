// Rendered evidence is a distinct acquisition record, not a provider message.
export const EVIDENCE_MAX_TEXT=24000,EVIDENCE_MAX_BYTES=128*1024;
export const normalizeEvidence=s=>String(s??'').replace(/\s+/gu,' ').trim();
const disclaimer=/(?:^|\n)\s*(?:ChatGPT は間違えることがあります。(?:重要な情報は確認してください。|ワークスペースのデータはモデルのトレーニングに使用されません。)|ChatGPT can make mistakes\. Check important info\.)\s*$/u;
export function cleanRenderedExcerpt(text){
  return text.trim().replace(disclaimer,'').trim().replace(/^(?:(?:思考中|Thinking(?:\.\.\.|…)?|完了しました|Completed)[ \t]*(?:\n|$)\s*)+/u,'').trim();
}

export function plainPrompt(message){
  if(message?.role!=='user'||!Array.isArray(message.parts)||message.parts.length!==1||message.parts[0].kind!=='markdown'||message.parts[0].availability!=='inline')return null;
  const text=message.parts[0].text;
  if(!text||text.length>8000||/[<>{}\x60*_\[\]#|]/.test(text))return null;
  return normalizeEvidence(text);
}
// Exact ordered, unique anchors only. The text is never assigned a fabricated
// assistant ID or claimed complete. The excerpt is bounded and stays inspectable.
export function evidenceAfterPrompt(rendered,prompt){
  if(typeof rendered!=='string'||rendered.length>EVIDENCE_MAX_TEXT||!prompt)return null;
  const lines=rendered.split('\n'),matches=[];
  for(let i=0;i<lines.length;i++){
    if(!lines[i].trim())continue;
    let text='';
    for(let j=i;j<lines.length&&j<i+128;j++){
      const line=normalizeEvidence(lines[j]);if(!line)continue;
      text+=(text?' ':'')+line;
      if(text===prompt){matches.push(j);break;}
      if(text.length>=prompt.length||!prompt.startsWith(text+' '))break;
    }
  }
  if(matches.length!==1)return null;
  // The disclaimer is excluded only when it is a standalone trailing UI line.
  const raw=cleanRenderedExcerpt(lines.slice(matches[0]+1).join('\n'));
  return raw||null;
}
export const hasReadableAssistant=message=>message.role==='assistant'&&message.parts.some(p=>['markdown','writing-block','code'].includes(p.kind)&&p.availability==='inline'&&p.text.trim());
export function evidenceForTimeline(entries,evidence){
  const byAnchor=new Map();
  for(const row of evidence??[]){
    const matches=entries.flatMap((e,i)=>e.message.providerId===row.anchorId&&plainPrompt(e.message)===row.prompt?[i]:[]);
    if(matches.length!==1)continue;
    const i=matches[0];
    // Canonical message records take precedence. The independent evidence
    // remains in storage and is still available through the evidence inspector.
    let hasAssistant=false;
    for(let j=i+1;j<entries.length&&entries[j].message.role!=='user';j++){
      if(hasReadableAssistant(entries[j].message)){hasAssistant=true;break;}
    }
    const text=cleanRenderedExcerpt(row.text);
    if(!hasAssistant&&text)byAnchor.set(entries[i].id,{...row,text});
  }
  return byAnchor;
}
