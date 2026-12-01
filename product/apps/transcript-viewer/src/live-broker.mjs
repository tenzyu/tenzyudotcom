import {liveState} from '../../../packages/transcript-storage/src/live.mjs';
export function createLiveBroker(directory,{interval=500}={}){
  const clients=new Map();let timer=null,running=false,last='',payload='',heartbeat=0;
  function remove(res){clients.delete(res);if(!clients.size&&timer){clearInterval(timer);timer=null;last='';payload='';}}
  function write(res,data){
    const client=clients.get(res);if(!client||res.destroyed){remove(res);return;}
    if(res.writableNeedDrain){if(data.startsWith('data: '))client.pending=data;if(Date.now()-client.blockedAt>10000){remove(res);res.destroy();}return;}
    client.pending=null;
    if(!res.write(data))client.blockedAt=Date.now();
  }
  async function tick(){
    if(running||!clients.size)return;running=true;
    try{
      const state=await liveState(directory),key=state.generation+':'+state.revision;
      if(key!==last){last=key;payload='data: '+JSON.stringify(state)+'\n\n';for(const res of clients.keys())write(res,payload);}
      else if(Date.now()-heartbeat>15000)for(const res of clients.keys())write(res,': heartbeat\n\n');
      if(Date.now()-heartbeat>15000)heartbeat=Date.now();
    }catch{for(const res of clients.keys()){remove(res);res.destroy();}}
    finally{running=false;}
  }
  return {subscribe(res){
    if(clients.size>=16){res.writeHead(503);res.end();return;}
    res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','Connection':'keep-alive'});
    res.flushHeaders();clients.set(res,{pending:null,blockedAt:0});res.on('close',()=>remove(res));res.on('drain',()=>{const client=clients.get(res);if(client?.pending)write(res,client.pending);});
    if(payload)write(res,payload);
    if(!timer){timer=setInterval(()=>{void tick();},interval);timer.unref();}
    void tick();
  },close(){for(const res of clients.keys())res.end();clients.clear();if(timer)clearInterval(timer);timer=null;}};
}
