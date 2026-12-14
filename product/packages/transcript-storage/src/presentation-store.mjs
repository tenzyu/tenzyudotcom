import {createHash} from 'node:crypto';
import {artifactBlocks} from '../../transcript-core/src/rich-source.mjs';
import {validateArtifact,ARTIFACT_MAX_BYTES} from '../../transcript-core/src/presentation-artifact.mjs';
import {getMessageContext} from './archive-db.mjs';
import {attachBytes,loadAttachment,attachmentInfo} from './attachments.mjs';
const hash=v=>createHash('sha256').update(v).digest('hex');
export function presentationReference(snapshot,messageId,partIndex,blockIndex){
  const message=snapshot?.messages[messageId],part=message?.parts[partIndex];
  if(snapshot?.source.provider!=='chatgpt'||message?.role!=='assistant'||!['markdown','writing-block'].includes(part?.kind)||part.availability!=='inline')return null;
  const block=artifactBlocks(part.text).find(b=>b.index===blockIndex);if(!block)return null;
  return {key:hash(JSON.stringify(['presentation-v1',snapshot.source,message.providerId,hash(part.text),partIndex,blockIndex])),size:null,anchors:block.anchors};
}
export async function presentationContext(directory,digest,message,part){
  const context=await getMessageContext(directory,digest,message),p=context?.message.parts[part];
  if(!p)return null;
  const snapshot={source:context.source,messages:{[message]:context.message}};
  return artifactBlocks(p.text).map(b=>({block:b.index,reference:presentationReference(snapshot,message,part,b.index)})).filter(b=>b.reference);
}
export async function storePresentation(directory,reference,artifact){
  const value=validateArtifact(artifact,reference.anchors);
  const bytes=Buffer.from(JSON.stringify(value));if(bytes.length>ARTIFACT_MAX_BYTES)throw Error('Artifact too large');
  return attachBytes(directory,reference,bytes);
}
export async function loadPresentation(directory,reference){
  const bytes=await loadAttachment(directory,reference);
  if(!bytes)return null;
  if(bytes.length>ARTIFACT_MAX_BYTES)throw Error('Invalid stored artifact');
  return validateArtifact(JSON.parse(bytes.toString('utf8')),reference.anchors);
}
export const presentationInfo=attachmentInfo;
