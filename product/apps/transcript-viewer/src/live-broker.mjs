import {liveState} from '../../../packages/transcript-storage/src/live.mjs';
export function createLiveBroker(directory,{interval=500}={}){
  const clients=new Set();let timer=null,running=false,last='',payload='',heartbeat=0;
  function remove(res){clients.delete(res);if(!clients.size&&timer){clearInterval(timer);timer=null;last='';payload='';}}
  function write(res,data){if(res.destroyed||!res.write(data)){remove(res);res.destroy();}}
  async function tick(){
    if(running||!clients.size)return;running=true;
    try{
      const state=await liveState(directory),key=state.generation+':'+state.revision;
      if(key!==last){last=key;payload='data: '+JSON.stringify(state)+'\n\n';for(const res of clients)write(res,payload);}
      else if(Date.now()-heartbeat>15000)for(const res of clients)write(res,': heartbeat\n\n');
      if(Date.now()-heartbeat>15000)heartbeat=Date.now();
    }catch{for(const res of clients){remove(res);res.destroy();}}
    finally{running=false;}
  }
  return {subscribe(res){
    if(clients.size>=16){res.writeHead(503);res.end();return;}
    res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','Connection':'keep-alive'});
    res.flushHeaders();clients.add(res);res.on('close',()=>remove(res));
    if(payload)write(res,payload);
    if(!timer){timer=setInterval(()=>{void tick();},interval);timer.unref();}
    void tick();
  },close(){for(const res of clients)res.end();clients.clear();if(timer)clearInterval(timer);timer=null;}};
}
