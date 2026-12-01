const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// Acquisition only drives normal page UI. The capture session owns the cursor chain.
export async function acquireHistory({session,check,scroll,readDom,now=()=>performance.now(),pause=sleep}){
  const deadline=now()+120000;
  function progress(){
    check();
    const {inflight,omitted,lastFailure}=session.summary();
    if(omitted)throw new Error('Capture failed: '+lastFailure);
    return {cursor:session.historyCursor(),inflight};
  }
  async function waitFor(read,message,limit=15000){
    const until=Math.min(deadline,now()+limit);
    do{
      check();
      const value=await read();
      check();
      if(value)return value;
      await pause(75);
    }while(now()<until);
    throw new Error(message);
  }
  let current=await waitFor(()=>{
    const p=progress();
    return p.cursor!==undefined&&!p.inflight?p:null;
  },'Initial conversation response not captured');
  let moved=false;
  try{
    while(current.cursor!==null){
      const cursor=current.cursor;
      let nextScroll=0;
      current=await waitFor(async()=>{
        const p=progress();
        if(!p.inflight&&p.cursor!==cursor)return p;
        if(!p.inflight&&now()>=nextScroll){
          moved=true;
          await scroll('oldest');
          nextScroll=now()+500;
        }
        return null;
      },'History pagination stalled; no complete export saved');
    }
    if(moved)await waitFor(()=>scroll('latest'),'Could not restore latest messages',5000);
    return await waitFor(async()=>{
      const p=progress();
      if(p.inflight||p.cursor!==null)return null;
      const dom=await readDom();
      return dom?.rows?.length?dom:null;
    },'Conversation DOM not ready',5000);
  }catch(error){
    if(moved)try{check();await scroll('latest');}catch{}
    throw error;
  }
}
