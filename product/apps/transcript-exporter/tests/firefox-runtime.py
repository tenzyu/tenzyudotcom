"""Exercise the built extension in Firefox against a synthetic loopback conversation."""
import http.server
import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import time
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
CID = "00000000-0000-4000-8000-000000000009"
MID = "00000000-0000-4000-8000-000000000001"
OLDER = "00000000-0000-4000-8000-000000000002"
BODY = json.dumps({"conversation_id":CID,"title":"Fixture","current_node":MID,
    "create_time":1,"update_time":2,"messages":[{"id":MID,"author":{"role":"user"},"channel":None,
    "recipient":"all","content":{"content_type":"text","parts":["Synthetic 日本語"]},"metadata":{}}],
    "page_info":{"start_cursor":MID,"end_cursor":MID,"has_previous_page":False,"has_next_page":False}},
    ensure_ascii=False).encode()
ROOT_PAGE=json.loads(BODY)
ROOT_PAGE["page_info"]["has_previous_page"]=True
OLDER_PAGE={"conversation_id":CID,"messages":[{**ROOT_PAGE["messages"][0],"id":OLDER,
    "content":{"content_type":"text","parts":["Older message"]}}],
    "page_info":{"start_cursor":OLDER,"end_cursor":OLDER,"has_previous_page":False,"has_next_page":True}}

def until(fn, description, seconds=30):
    deadline=time.monotonic()+seconds
    while time.monotonic()<deadline:
        result=fn()
        if result:return result
        time.sleep(.1)
    raise AssertionError(description)

def main():
    class Fixture(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path=="/fixture-userscript.js":
                body=self.user_script.encode();mime="text/javascript; charset=utf-8"
            elif self.path.startswith("/backend-api/conversations/"):
                if "/messages?" in self.path:body=json.dumps(OLDER_PAGE).encode()
                elif "?num_turns=10" in self.path:body=json.dumps(ROOT_PAGE).encode()
                else:body=BODY
                mime="application/json"
            elif "?auto=1" in self.path:
                body=('''<title>Fixture</title><main style="height:200px;overflow:auto">
                    <div style="height:400px"></div><div data-message-id="'''+MID+'''" data-message-author-role="user">Synthetic 日本語</div></main>
                    <script>
                    const main=document.querySelector('main');
                    main.scrollTop=main.scrollHeight;
                    let loading=false;
                    fetch('/backend-api/conversations/'''+CID+'''?num_turns=10',{cache:'no-store'});
                    main.addEventListener('scroll',async()=>{
                      if(main.scrollTop!==0||loading)return;
                      loading=true;
                      const page=await fetch("/backend-api/conversations/'''+CID+'''/messages?before='''+MID+'''",{cache:'no-store'}).then(r=>r.json());
                      const older=document.createElement('div');
                      older.dataset.messageId=page.messages[0].id;
                      older.dataset.messageAuthorRole='user';
                      older.textContent='Older message';
                      main.prepend(older);
                    });
                    </script>''').encode()
                if "userscript=1" in self.path:
                    body=body.replace(b'<script>',b'<script src="/fixture-userscript.js"></script><script>',1)
                mime="text/html; charset=utf-8"
            else:
                body=('<title>Fixture</title><main><div data-message-id="'+MID+
                    '" data-message-author-role="user">Synthetic 日本語</div></main>'
                    '<script>fetch("/backend-api/conversations/'+CID+'",{cache:"no-store"});</script>').encode()
                mime="text/html; charset=utf-8"
            self.send_response(200)
            self.send_header("Content-Type",mime)
            self.send_header("Content-Length",str(len(body)))
            self.end_headers()
            self.wfile.write(body)
    server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture)
    threading.Thread(target=server.serve_forever,daemon=True).start()
    origin=f"http://127.0.0.1:{server.server_port}"
    try:
        with tempfile.TemporaryDirectory(prefix="transcript-firefox-") as tmp:
            tmp=Path(tmp);downloads=tmp/"downloads";downloads.mkdir()
            home=tmp/"home";home.mkdir();native=tmp/"native";native.mkdir()
            env={**os.environ,"HOME":str(home)}
            subprocess.run(["node",str(ROOT/"scripts/install-native-host.mjs")],env=env,check=True,timeout=30)
            xpi=tmp/"fixture.xpi"
            manifest=json.loads((ROOT/"dist/manifest.json").read_text())
            assert manifest["permissions"]==["downloads","storage","nativeMessaging","webRequest","webRequestBlocking","https://chatgpt.com/*"]
            manifest["permissions"][-1]="http://127.0.0.1/*"
            manifest["content_scripts"][0]["matches"]=["http://127.0.0.1/*"]
            manifest["background"]["scripts"].append("fixture-background.js")
            manifest["content_scripts"][0]["js"].append("fixture-content.js")
            with zipfile.ZipFile(xpi,"w") as z:
                z.writestr("manifest.json",json.dumps(manifest))
                for path in (ROOT/"dist").iterdir():
                    if path.name=="manifest.json" or not path.is_file():continue
                    if path.suffix==".js":
                        script=path.read_text().replace("https://chatgpt.com",origin)
                        script=script.replace('origin + "/backend-api/conversations/*"', '"http://127.0.0.1/backend-api/conversations/*"')
                        z.writestr(path.name,script)
                    elif path.name=="popup.html":
                        z.writestr(path.name,path.read_text().replace("</body>",'<script defer src="fixture-popup.js"></script></body>'))
                    else:z.write(path,path.name)
                z.writestr("fixture-background.js", """browser.runtime.onMessage.addListener((m,s)=>{
                  if(m?.type==='fixture-open')return browser.tabs.create({url:browser.runtime.getURL('popup.html'),active:false}).then(()=>true);
                  if(m?.type==='fixture-command')return browser.runtime.sendMessage({...m,type:'fixture-ui',tabId:s.tab.id});
                  return false;
                });""")
                z.writestr("fixture-content.js", """document.addEventListener('fixture-command',async()=>{
                  const root=document.documentElement;
                  try{root.dataset.fixtureResponse=JSON.stringify(await browser.runtime.sendMessage({
                    ...JSON.parse(root.dataset.fixtureCommand),type:JSON.parse(root.dataset.fixtureCommand).action==='open'?'fixture-open':'fixture-command'
                  }));}catch(e){root.dataset.fixtureResponse=JSON.stringify({error:String(e)});}
                });""")
                z.writestr("fixture-popup.js", """let acquisition;
                browser.runtime.onMessage.addListener(m=>{
                  if(m?.type!=='fixture-ui')return false;
                  return (async()=>{
                    if(m.action==='ready')return {ok:true};
                    if(m.action==='acquire-launch'){
                      acquisition=browser.runtime.sendMessage({type:'transcript-action',action:'acquire',format:'json',tabId:m.tabId});
                      return {ok:true};
                    }
                    if(m.action==='acquire-result')return acquisition??{ok:false,error:'No acquisition'};
                    if(m.action==='directory'){
                      await browser.storage.local.set({directory:m.directory});
                      return {ok:true};
                    }
                    return browser.runtime.sendMessage({type:'transcript-action',action:m.action,format:m.format,tabId:m.tabId});
                  })();
                });""")
            with open(tmp/"driver.log","w+") as log:
                driver=subprocess.Popen(["geckodriver","--host","127.0.0.1","--port","4445"],stdout=log,stderr=log,env=env)
                session=None
                def request(method,path,body=None):
                    req=urllib.request.Request("http://127.0.0.1:4445"+path,
                        data=json.dumps(body).encode() if body is not None else None,
                        method=method,headers={"Content-Type":"application/json"})
                    with urllib.request.urlopen(req,timeout=60) as res:return json.load(res)["value"]
                def ready():
                    try:return request("GET","/status").get("ready")
                    except OSError:return False
                try:
                    until(ready,"geckodriver ready")
                    created=request("POST","/session",{"capabilities":{"alwaysMatch":{"browserName":"firefox",
                        "moz:firefoxOptions":{"args":["-headless"],"prefs":{"browser.download.folderList":2,
                        "browser.download.dir":str(downloads),"browser.download.useDownloadDir":True,
                        "browser.helperApps.neverAsk.saveToDisk":"application/json,text/html","network.proxy.type":0}}}}})
                    session="/session/"+created["sessionId"]
                    request("POST",session+"/moz/addon/install",{"path":str(xpi),"temporary":True})
                    request("POST",session+"/url",{"url":origin+"/c/"+CID})
                    def js(script):return request("POST",session+"/execute/sync",{"script":script,"args":[]})
                    until(lambda:js("return document.querySelectorAll('.transcript-export-controls button').length===2"),"content controls")
                    js("document.querySelector('.transcript-export-controls button').click()")
                    until(lambda:js("return document.querySelector('.transcript-export-controls button').textContent==='Exported JSON'"),"JSON completed")
                    files=until(lambda:[p for p in downloads.rglob("*.json") if p.stat().st_size>0],"JSON downloaded")
                    snapshot=json.loads(files[0].read_text())
                    assert snapshot["coverage"]["activePath"]=="partial"
                    assert snapshot["messages"]["m0"]["parts"][0]["text"]=="Synthetic 日本語"
                    js("document.querySelectorAll('.transcript-export-controls button')[1].click()")
                    until(lambda:js("return document.querySelectorAll('.transcript-export-controls button')[1].textContent==='Exported HTML'"),"HTML completed")
                    html=until(lambda:[p for p in downloads.rglob("*.html") if p.stat().st_size>0],"HTML downloaded")
                    assert "Synthetic 日本語" in html[0].read_text()
                    def command(action, **kwargs):
                        js("delete document.documentElement.dataset.fixtureResponse")
                        request("POST",session+"/execute/sync",{"script":"document.documentElement.dataset.fixtureCommand=JSON.stringify(arguments[0]);document.dispatchEvent(new Event('fixture-command'));","args":[{"action":action,**kwargs}]})
                        result=until(lambda:js("return document.documentElement.dataset.fixtureResponse"),"fixture response",90)
                        return json.loads(result)
                    assert command("open") is True
                    until(lambda:command("ready").get("ok"),"popup ready")
                    started=command("start");assert started.get("ok"),started
                    data=request("POST",session+"/execute/async",{"script":"const done=arguments[arguments.length-1];fetch(arguments[0],{cache:'no-store'}).then(r=>r.text()).then(done,e=>done(String(e)));","args":[origin+"/backend-api/conversations/"+CID]})
                    assert data==BODY.decode(), "Response forwarding must preserve every byte"
                    def ready_capture():
                        state=command("status")
                        info=state.get("observation") or {}
                        if info.get("omitted"):raise AssertionError(state)
                        return state if info.get("captures")==1 and info.get("inflight")==0 else None
                    observing=until(ready_capture,"network capture ready");print("Observation:",observing,flush=True)
                    result=command("observed",format="json")
                    assert result.get("ok"),result
                    observed=until(lambda:[p for p in downloads.rglob("*.json") if p not in files],"observed download")
                    snap=json.loads(observed[0].read_text())
                    assert snap["capture"]["method"]=="observed-network"
                    assert snap["messages"]["m0"]["parts"][0]["text"]=="Synthetic 日本語"
                    request("POST",session+"/url",{"url":origin+"/c/"+CID+"?auto=1"})
                    until(lambda:js("return document.querySelectorAll('.transcript-export-controls button').length===2"),"auto fixture ready")
                    before=set(downloads.rglob("*.json"))
                    js("document.documentElement.dataset.fixtureBeforeReload='yes';document.documentElement.dataset.fixtureCommand=JSON.stringify({action:'acquire-launch'});document.dispatchEvent(new Event('fixture-command'));")
                    until(lambda:js("return !document.documentElement.dataset.fixtureBeforeReload && document.querySelectorAll('.transcript-export-controls button').length>=2"),"automatic reload")
                    result=command("acquire-result")
                    assert result.get("ok"),result
                    assert result["coverage"]["activePath"]=="observed-complete",result
                    auto=until(lambda:[p for p in downloads.rglob("*.json") if p not in before],"automatic history download")
                    snapshot=json.loads(auto[0].read_text())
                    assert [snapshot["messages"][key]["providerId"] for key in snapshot["activePath"]]==[OLDER,MID],snapshot
                    request("POST",session+"/url",{"url":origin+"/c/"+CID})
                    until(lambda:js("return document.querySelectorAll('.transcript-export-controls button').length===2"),"native fixture ready")
                    assert command("directory",directory=str(native)).get("ok")
                    started=command("start");assert started.get("ok"),started
                    data=request("POST",session+"/execute/async",{"script":"const done=arguments[arguments.length-1];fetch(arguments[0],{cache:'no-store'}).then(r=>r.text()).then(done,e=>done(String(e)));","args":[origin+"/backend-api/conversations/"+CID]})
                    assert data==BODY.decode()
                    observing=until(ready_capture,"native capture ready");print("Observation:",observing,flush=True)
                    result=command("observed",format="json")
                    assert result.get("ok"),result
                    saved=until(lambda:list(native.glob("*.json")),"native snapshot")
                    assert json.loads(saved[0].read_text())["capture"]["method"]=="observed-network"
                    # Exercise the actual userscript bundle and DOM/network observer with
                    # a synthetic manager API. Receiver HTTP is separately tested by Node.
                    user=(ROOT/"dist/transcript-exporter.user.js").read_text().replace("https://chatgpt.com",origin)
                    shim="""
                    window.fixtureArchive={sent:[],store:new Map([['receiver-token','a'.repeat(64)]])};
                    const archive=window.fixtureArchive;
                    window.GM_info={isIncognito:false};
                    window.GM={getValue:async(k,d)=>archive.store.get(k)??d,setValue:async(k,v)=>archive.store.set(k,v),
                      deleteValue:async k=>{archive.store.delete(k);document.documentElement.dataset.pendingCount=String([...archive.store.keys()].filter(k=>k.startsWith('pending:')).length);},
                      listValues:async()=>[...archive.store.keys()]};
                    window.GM_registerMenuCommand=()=>{};
                    window.GM_addElement=(tag,attrs)=>{const el=document.createElement(tag);Object.assign(el,attrs);document.head.append(el);return el;};
                    const stable=v=>Array.isArray(v)?'['+v.map(stable).join(',')+']':v!==null&&typeof v==='object'?
                      '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}':JSON.stringify(v);
                    window.GM_xmlhttpRequest=async opts=>{
                      const snapshot=JSON.parse(opts.data),{id,exportedAt,...payload}=snapshot;
                      const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(stable(payload)));
                      const digest=Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
                      archive.sent.push(snapshot);
                      document.documentElement.dataset.archiveSent=JSON.stringify(archive.sent);
                      opts.onload({status:200,responseText:JSON.stringify({ok:true,digest})});
                    };
                    """
                    Fixture.user_script=shim+"\n"+user
                    request("POST",session+"/url",{"url":origin+"/c/"+CID+"?auto=1&userscript=1"})
                    def archived():
                        return json.loads(js("return document.documentElement.dataset.archiveSent || '[]'"))
                    complete=until(lambda:next((s for s in archived() if s["coverage"]["activePath"]=="observed-complete"),None),"automatic userscript pagination")
                    assert [complete["messages"][key]["providerId"] for key in complete["activePath"]]==[OLDER,MID],complete
                    before=len(archived())
                    js("document.querySelector('[data-message-id=\""+MID+"\"]').append(' updated')")
                    until(lambda:len(archived())>before,"automatic update")
                    second=archived()[-1]
                    assert any("updated" in part["text"] for m in second["messages"].values() for part in m["parts"]),second
                    assert second["coverage"]["activePath"]=="partial",second
                    count=len(archived())
                    js("document.querySelector('[data-message-id]').append(document.createElement('span'))")
                    time.sleep(1.2)
                    assert len(archived())==count
                    until(lambda:js("return document.documentElement.dataset.pendingCount==='0'"),"outbox acknowledgement")
                    print(json.dumps({"firefox":created["capabilities"].get("browserVersion"),"visibleJson":"pass","derivedHtml":"pass","observedNetwork":"pass","automaticHistory":"pass","nativeMessaging":"pass","userscriptFixture":"pass"}))
                except Exception:
                    log.seek(0);print(log.read()[-1000:]);raise
                finally:
                    if session:
                        try:request("DELETE",session)
                        except Exception:pass
                    driver.terminate();driver.wait(timeout=10)
    finally:server.shutdown()

if __name__=="__main__":main()
