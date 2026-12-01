// Rendered evidence is a distinct acquisition record, not a provider message.
export const EVIDENCE_MAX_TEXT=24000,EVIDENCE_MAX_BYTES=128*1024;
export const normalizeEvidence=s=>String(s??'').replace(/\s+/gu,' ').trim();
export function plainPrompt(message){
  if(message?.role!=='user'||message.parts.length!==1||message.parts[0].kind!=='markdown'||message.parts[0].availability!=='inline')return null;
  const text=message.parts[0].text;
  if(!text||text.length>8000||/[<>{}\x60*_\[\]#|]/.test(text))return null;
  return normalizeEvidence(text);
}
// Exact ordered, unique anchors only. The text is never assigned a fabricated
// assistant ID or claimed complete. The excerpt is bounded and stays inspectable.
export function evidenceAfterPrompt(rendered,prompt){
  if(typeof rendered!=='string'||rendered.length>EVIDENCE_MAX_TEXT||!prompt)return null;
  const tokens=[...rendered.matchAll(/\S+/gu)],ends=[];let text='';
  for(const token of tokens){if(text)text+=' ';text+=token[0];ends.push([text.length,token.index+token[0].length]);}
  const start=text.indexOf(prompt);
  if(start<0||text.indexOf(prompt,start+1)>=0||start>0&&text[start-1]!==' '||start+prompt.length<text.length&&text[start+prompt.length]!==' ')return null;
  const end=ends.find(([offset])=>offset===start+prompt.length)?.[1];if(end===undefined)return null;
  // The disclaimer is excluded only when it is a standalone trailing UI line.
  const raw=rendered.slice(end).trim().replace(/(?:^|\n)\s*(?:ChatGPT は間違えることがあります。重要な情報は確認してください。|ChatGPT can make mistakes\. Check important info\.)\s*$/u,'').trim();
  return raw||null;
}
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
      if(entries[j].message.role==='assistant'&&entries[j].message.parts.some(p=>p.kind==='markdown'||p.kind==='writing-block')){hasAssistant=true;break;}
    }
    if(!hasAssistant)byAnchor.set(entries[i].id,row);
  }
  return byAnchor;
}
