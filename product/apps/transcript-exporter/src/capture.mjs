import {matchRequest} from '../../../packages/transcript-core/src/chatgpt.mjs';

export const origin='https://chatgpt.com';
export const conversationId=url=>{
  try{
    const u=new URL(url);
    if(u.origin!==origin)return null;
    return /^(?:\/g\/[A-Za-z0-9_-]+)?\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/.exec(u.pathname)?.[1]??null;
  }catch{return null;}
};
export function historyCursor(captures){
  const pages=new Map();
  for(const capture of captures){
    const request=matchRequest(capture);
    if(request.kind==='tree')return null;
    if(request.kind!=='revision')pages.set(request.cursor,capture.response.page_info);
  }
  if(!pages.has(null))return undefined;
  let cursor=null;
  const seen=new Set();
  while(pages.has(cursor)){
    if(seen.has(cursor))throw new Error('History cursor cycle');
    seen.add(cursor);
    const info=pages.get(cursor);
    if(typeof info?.has_previous_page!=='boolean')throw new Error('Invalid history page');
    if(!info.has_previous_page)return null;
    if(typeof info.start_cursor!=='string'||!info.start_cursor)throw new Error('Missing history cursor');
    cursor=info.start_cursor;
  }
  return cursor;
}
