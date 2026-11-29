// A byte-forwarding tap. Only the observer is stopped on an acquisition limit.
export function tapResponse(filter,{maxBytes,reserve,release,onBody,onFinished}){
  let chunks=[],size=0,finished=false;
  function finish(){
    if(finished)return false;
    finished=true;
    release(size);chunks=[];size=0;
    onFinished();
    return true;
  }
  function abandon(){
    try{filter.disconnect();}finally{finish();}
  }
  filter.ondata=event=>{
    try{filter.write(event.data);}
    catch{abandon();return;}
    if(finished)return;
    const bytes=new Uint8Array(event.data);
    if(size+bytes.byteLength>maxBytes||!reserve(bytes.byteLength)){abandon();return;}
    size+=bytes.byteLength;
    try{chunks.push(bytes.slice());}catch{abandon();}
  };
  filter.onstop=()=>{
    try{
      filter.close();
      if(finished)return;
      const decoder=new TextDecoder('utf-8',{fatal:true});
      const parts=chunks.map(chunk=>decoder.decode(chunk,{stream:true}));
      parts.push(decoder.decode());
      onBody(parts.join(''),size);
    }catch{
      try{filter.disconnect();}catch{}
    }finally{finish();}
  };
  filter.onerror=()=>{try{abandon();}catch{}};
  return {abandon};
}
