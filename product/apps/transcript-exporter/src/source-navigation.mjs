const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function createMessageJump(){
  let previous='';
  return (hash,document)=>{
    const id=hash.startsWith('#transcript-message=')?hash.slice(20):'';
    if(!uuid.test(id)){previous='';return false;}
    if(previous===id)return true;
    const node=document.querySelector('[data-message-id="'+id+'"]');if(!node)return false;
    node.scrollIntoView({block:'center',behavior:'instant'});previous=id;return true;
  };
}
export function discoverRevision(document,snapshot,session){
  const pending=snapshot.revisions.filter(r=>r.coverage==='not-loaded');
  if(!pending.length)return 'No pending observed revision anchor';
  const attempted=session.revisionAttempts??=new Set();
  for(const revision of pending){
    const id=snapshot.messages[revision.anchorMessageId]?.providerId;
    if(!uuid.test(id??'')||attempted.has(id)||attempted.size>=32)continue;
    const message=document.querySelector('[data-message-id="'+id+'"]');
    // Never drive previous/next response controls. Only explicit collapsed version lists.
    const control=message?.querySelector('button[data-testid="show-versions"][aria-expanded="false"],button[data-testid="message-versions"][aria-expanded="false"]');
    if(!control||control.disabled)continue;
    attempted.add(id);control.click();return 'Requested visible version list';
  }
  return 'No eligible read-only version control';
}
