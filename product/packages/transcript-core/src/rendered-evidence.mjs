// Rendered evidence is a distinct acquisition record, not a provider message.
import {renderedFooter,RENDERED_TEXT_LIMIT} from './rendered-surface.mjs';
export const EVIDENCE_MAX_TEXT=RENDERED_TEXT_LIMIT,EVIDENCE_MAX_BYTES=128*1024;
export const normalizeEvidence=s=>String(s??'').replace(/\s+/gu,' ').trim();
export function cleanRenderedExcerpt(text){
  return text.trim().replace(renderedFooter,'').trim().replace(/^(?:(?:思考中|Thinking(?:\.\.\.|…)?|完了しました|Completed)[ \t]*(?:\n|$)\s*)+/u,'').trim();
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
export function conversationTurns(entries){
  const turns=[];let turn=null;
  for(const entry of entries){
    if(entry.message.role==='user'){turn={user:entry,replies:[]};turns.push(turn);}
    else if(turn&&hasReadableAssistant(entry.message))turn.replies.push(entry);
  }
  return turns;
}
export function evidenceForTimeline(entries,evidence){
  const byAnchor=new Map(),owners=new Map();
  for(const turn of conversationTurns(entries)){
    const prompt=plainPrompt(turn.user.message);if(!prompt)continue;
    const key=JSON.stringify([turn.user.message.providerId,prompt]);
    owners.set(key,owners.has(key)?null:turn);
  }
  for(const row of evidence??[]){
    const turn=owners.get(JSON.stringify([row.anchorId,row.prompt]));
    const text=cleanRenderedExcerpt(row.text);
    // The same turn semantics govern both reconstruction and coverage.
    if(turn&&!turn.replies.length&&text)byAnchor.set(turn.user.id,{...row,text});
  }
  return byAnchor;
}
