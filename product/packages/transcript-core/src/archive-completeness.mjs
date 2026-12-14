import {conversationTurns,evidenceForTimeline} from './rendered-evidence.mjs';
import {recoverRenderedExcerpts} from './rendered-recovery.mjs';

// Assess only the available evidence. An unanswered user prompt is not proof
// of a missing assistant turn; it is a gap in our observed coverage.
export function projectArchiveEvidence(entries,{known=entries,legacy=[],observations=[],providerPath='unknown',nativeDigests=new Set()}={}){
  const excerpts=recoverRenderedExcerpts(entries,observations,known);
  const aligned=evidenceForTimeline(entries,[...legacy,...excerpts]);
  const turns={known:0,providerBacked:0,identifiedOther:0,recovered:0,withoutObservedReply:0,
    structuredRecovered:0,textOnlyRecovered:0,unverifiedEnd:0,multipleVersions:0};
  const represented=new Set();
  for(const turn of conversationTurns(entries)){
    turns.known++;
    if(turn.replies.length){
      if(turn.replies.some(entry=>entry.observations?.some(o=>nativeDigests.has(o.digest))))turns.providerBacked++;
      else turns.identifiedOther++;
      continue;
    }
    const row=aligned.get(turn.user.id);
    if(!row){turns.withoutObservedReply++;continue;}
    turns.recovered++;
    if(row.presentation)turns.structuredRecovered++;else turns.textOnlyRecovered++;
    if(row.boundary!=='next-known-prompt')turns.unverifiedEnd++;
    if((row.variantCount??1)>1)turns.multipleVersions++;
    for(const r of [row,...(row.alternatives??[])])if(r.sourceObservation)represented.add(r.sourceObservation);
  }
  const unavailableParts=entries.reduce((n,e)=>n+e.message.parts.filter(p=>p.availability==='unavailable'||p.availability==='reference-only').length,0);
  const rendered={observations:observations.length,legacy:legacy.length,structured:observations.filter(o=>o.presentation).length,
    textOnly:observations.filter(o=>!o.presentation).length,truncated:observations.filter(o=>o.truncated).length,
    notInSelectedExcerpts:observations.filter(o=>!represented.has(o.key)).length};
  const gaps=[];
  if(providerPath!=='observed-complete')gaps.push('provider-path-unverified');
  if(turns.withoutObservedReply)gaps.push('no-observed-reply');
  if(turns.recovered)gaps.push('identity-unverified');
  if(turns.identifiedOther)gaps.push('identified-reply-without-native-provenance');
  if(turns.unverifiedEnd)gaps.push('response-end-unverified');
  if(turns.textOnlyRecovered)gaps.push('presentation-text-only');
  if(turns.multipleVersions)gaps.push('multiple-observed-versions');
  if(rendered.truncated)gaps.push('truncated-rendered-observation');
  if(rendered.notInSelectedExcerpts)gaps.push('raw-observations-not-in-selected-excerpts');
  if(unavailableParts)gaps.push('unavailable-or-reference-only-parts');
  // Raw observations may duplicate provider content. Not selecting one is
  // not proof of loss or of an unaligned message.
  const status=!entries.length&&!observations.length&&!legacy.length?'no-evidence':
    turns.withoutObservedReply||turns.recovered||unavailableParts?'partial':
    entries.length&&turns.known===turns.providerBacked&&turns.known>0&&providerPath==='observed-complete'?'observed-path':'unknown';
  const completeness={version:1,status,freshness:'unverified',provider:{path:providerPath,messages:entries.length,unavailableParts},turns,rendered,gaps};
  return {legacy,observations,excerpts,completeness};
}
