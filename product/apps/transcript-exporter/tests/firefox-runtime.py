"""Exercise the built userscript in a browser against a synthetic loopback conversation."""
import http.server
import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import time
import urllib.request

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
ARTIFACT_SOURCE='''<card><row><text>**revision-8-display-primary/**</text></row>{#each [{f:"README.md"},{f:"RESUME.md"}] as v}<row><text>{v.f}</text></row>{/each}<row><text>evidence/</text><caption>Raw recording evidence</caption></row><row><text>probe/</text><caption>Capture probe fixtures</caption></row></card>\n\n<svg viewBox="0 0 200 90"><text x={position} y={20}>Splitcast Zero / R8</text><text x={20} y={45}>Display-primary Capture</text><text x={20} y={70}>Lease Broker</text></svg>'''
ARTIFACT_PAGE={**json.loads(BODY),"messages":[{**json.loads(BODY)["messages"][0],"author":{"role":"assistant"},"channel":"final","content":{"content_type":"text","parts":[ARTIFACT_SOURCE]}}]}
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
        def do_POST(self):
            if self.path!="/backend-api/f/conversation":
                self.send_error(404);return
            uid="00000000-0000-4000-8000-000000000003"
            aid="00000000-0000-4000-8000-000000000004"
            def message(mid,role,channel,text):
                return dict(id=mid,author=dict(role=role),channel=channel,recipient="all",content=dict(content_type="text",parts=[text]),metadata={},status="in_progress")
            events=[
                dict(type="input_message",conversation_id=CID,input_message=message(uid,"user",None,"test")),
                dict(p="",o="add",c=0,v=dict(conversation_id=CID,message=message(aid,"assistant","final",""))),
                dict(p="/message/content/parts/0",o="append",v="受信"),
                dict(v="成功"),
                dict(p="",o="patch",v=[dict(p="/message/status",o="replace",v="finished_successfully")]),
                "[DONE]"
            ]
            payloads=[("data: "+(event if isinstance(event,str) else json.dumps(event,ensure_ascii=False))+"\n\n").encode() for event in events]
            self.send_response(200)
            self.send_header("Content-Type","text/event-stream")
            self.send_header("Content-Length",str(sum(map(len,payloads))))
            self.end_headers()
            for i,payload in enumerate(payloads):
                self.wfile.write(payload);self.wfile.flush()
                if i==2:time.sleep(2.0)
        def do_GET(self):
            if self.path=="/fixture-userscript.js":
                body=self.user_script.encode();mime="text/javascript; charset=utf-8"
            elif self.path=="/backend-api/conversation/"+CID:
                aid="00000000-0000-4000-8000-000000000007"
                alt="00000000-0000-4000-8000-000000000008"
                def n(key,parent,children,message):return dict(id=key,parent=parent,children=children,message=message)
                base=json.loads(BODY)["messages"][0]
                answer={**base,"id":aid,"author":{"role":"assistant"},"channel":"final","content":{"content_type":"text","parts":["## Tree answer\\n\\n**Native graph**"]}}
                alternate={**answer,"id":alt,"content":{"content_type":"text","parts":["Alternative branch"]}}
                tree=dict(conversation_id=CID,title="Tree fixture",current_node=aid,mapping={
                    "root":n("root",None,[MID],None),MID:n(MID,"root",[aid,alt],base),
                    aid:n(aid,MID,[],answer),alt:n(alt,MID,[],alternate)})
                body=json.dumps(tree,ensure_ascii=False).encode();mime="application/json"
            elif self.path.startswith("/backend-api/conversations/"):
                if "?num_turns=12" in self.path:body=json.dumps({"conversation_id":CID,"new_schema":[]}).encode()
                elif "/messages?" in self.path:body=json.dumps(OLDER_PAGE).encode()
                elif "?num_turns=11" in self.path:body=json.dumps(ARTIFACT_PAGE).encode()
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
        with tempfile.TemporaryDirectory(prefix="transcript-browser-") as tmp:
            tmp=Path(tmp)
            browser=os.environ.get("TRANSCRIPT_BROWSER","firefox")
            driver_name="geckodriver" if browser=="firefox" else "chromedriver"
            with open(tmp/"driver.log","w+") as log:
                driver=subprocess.Popen([driver_name,"--port=4445"],stdout=log,stderr=log)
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
                    until(ready,"webdriver ready")
                    options={"browserName":"firefox","moz:firefoxOptions":{"args":["-headless"]}} if browser=="firefox" else {"browserName":"chrome","goog:chromeOptions":{"args":["--headless=new","--no-sandbox","--disable-dev-shm-usage"]}}
                    created=request("POST","/session",{"capabilities":{"alwaysMatch":options}})
                    session="/session/"+created["sessionId"]
                    def js(script):return request("POST",session+"/execute/sync",{"script":script,"args":[]})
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
                      if(opts.url.endsWith('/v1/rendered-evidence')){document.documentElement.dataset.evidence=opts.data;opts.onload({status:200,responseText:JSON.stringify({ok:true,saved:true})});return;}
                      if(opts.url.includes('/v1/presentation?')){if(opts.method==='POST'){(archive.artifacts??=[]).push(JSON.parse(opts.data));document.documentElement.dataset.artifacts=JSON.stringify(archive.artifacts);}opts.onload({status:200,responseText:JSON.stringify({ok:true,archived:opts.method==='POST'})});return;}
                      if(opts.url.endsWith('/v1/live')){document.documentElement.dataset.liveFrame=opts.data;opts.onload({status:200,responseText:'{"ok":true}'});return;}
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
                    def archived():return json.loads(js("return document.documentElement.dataset.archiveSent || '[]'"))
                    complete=until(lambda:next((s for s in archived() if s["coverage"]["activePath"]=="observed-complete"),None),"automatic pagination")
                    assert [complete["messages"][key]["providerId"] for key in complete["activePath"]]==[OLDER,MID]
                    count=len(archived())
                    js("document.querySelector('[data-message-id]').append(' DOM only')")
                    time.sleep(1.4)
                    assert len(archived())==count
                    until(lambda:'DOM only' in js("return document.documentElement.dataset.liveFrame || ''"),"live preview updated")
                    until(lambda:js("return document.documentElement.dataset.pendingCount==='0'"),"outbox acknowledgement")
                    js("document.querySelectorAll('[data-message-id],[data-message-author-role]').forEach(n=>{n.removeAttribute('data-message-id');n.removeAttribute('data-message-author-role');})")
                    until(lambda:json.loads(js("return document.documentElement.dataset.liveFrame || '{}'")).get("source")=="observed-network","network-only live connection")
                    js("document.querySelector('main').insertAdjacentHTML('beforeend','<div>Anonymous test2</div><div>Anonymous response</div><div hidden>PRIVATE_HIDDEN</div><form><textarea>PRIVATE_DRAFT</textarea></form><svg viewBox=\"0 0 100 40\" width=\"100\"><rect x=\"20\" width=\"60\" height=\"30\" fill=\"red\"/><text x=\"30\" y=\"20\">Resolved graph</text></svg>')")
                    def surface():
                        return json.loads(js("return document.documentElement.dataset.liveFrame || '{}'")).get("renderedTail")
                    until(lambda:surface() and "Anonymous response" in json.dumps(surface()),"rendered surface without IDs or provider request")
                    serialized=json.dumps(surface())
                    assert "PRIVATE_HIDDEN" not in serialized and "PRIVATE_DRAFT" not in serialized
                    assert "Resolved graph" not in serialized
                    # The composer boundary excludes the graph above. Before
                    # it, semantic HTML and resolved layout must be captured.
                    js("""document.querySelector('main form').insertAdjacentHTML('beforebegin','<section><h2>Rich heading</h2><p><strong>Verified</strong> <code>abc123</code> <a href="https://example.com/review">Review</a></p><div style="display:grid;grid-template-columns:1fr 1fr"><div>Accepted 16</div><div>Deferred 45</div></div><table><thead><tr><th>Metric</th><th>Count</th></tr></thead><tbody><tr><td>Resources</td><td>358</td></tr></tbody></table></section>')""")
                    until(lambda:surface() and "Rich heading" in surface()["text"] and surface().get("presentation"),"identity-free semantic surface")
                    def nodes(n):
                        if isinstance(n,list):
                            yield n
                            for child in n[2]:yield from nodes(child)
                    tree=list(nodes(surface()["presentation"]["node"]))
                    assert any(n[0]=="h2" for n in tree)
                    assert any(n[0]=="strong" for n in tree)
                    assert any(n[0]=="code" for n in tree)
                    assert any(n[0]=="a" and n[1].get("href")=="https://example.com/review" for n in tree)
                    assert any(n[0]=="table" for n in tree) and sum(n[0]=="td" for n in tree)==2
                    assert any(n[1].get("data-layout")=="grid-2" for n in tree)
                    js("document.querySelector('main form').remove();document.querySelector('main').insertAdjacentHTML('beforeend','<div>Before composer</div><textarea></textarea><div>PRIVATE_COMPOSER_FOOTER</div>')")
                    until(lambda:surface() and "Before composer" in surface()["text"],"composer boundary")
                    assert "PRIVATE_COMPOSER_FOOTER" not in surface()["text"]
                    assert len(archived())==count
                    js("void fetch('/backend-api/f/conversation',{method:'POST'}).then(r=>r.text())")
                    def current_live():
                        return json.loads(js("return document.documentElement.dataset.liveFrame || '{}'"))
                    until(lambda:current_live().get("source")=="observed-stream" and current_live().get("generating") and any(r["text"]=="受信" for r in current_live().get("rows",[])),"intermediate stream frame")
                    until(lambda:any(s["capture"]["method"]=="observed-stream" and any(p["text"]=="受信成功" for m in s["messages"].values() for p in m["parts"]) for s in archived()),"completed stream persisted")
                    js("document.querySelector('main textarea').insertAdjacentHTML('beforebegin','<div>test</div><div>test 正常受信。</div>')")
                    until(lambda:js("return !!document.documentElement.dataset.evidence"),"durable rendered evidence without reload")
                    js("""document.querySelector('main').innerHTML='<div>evidence/</div><section><strong>revision-8-display-primary/</strong><div>README.md</div><div>RESUME.md</div><div>evidence/</div><small>Raw recording evidence</small><div>probe/</div><small>Capture probe fixtures</small></section><svg width="200" height="90" viewBox="0 0 200 90"><rect width="200" height="90" fill="white"/><text x="10" y="20" fill="black">Splitcast Zero / R8</text><text x="20" y="45">Display-primary Capture</text><text x="20" y="70">Lease Broker</text></svg>';void fetch('/backend-api/conversations/"""+CID+"""?num_turns=11').then(r=>r.json())""")
                    until(lambda:len(json.loads(js("return document.documentElement.dataset.artifacts || '[]'")))>=2,"individual materialized artifacts")
                    artifacts=json.loads(js("return document.documentElement.dataset.artifacts"))
                    assert any("README.md" in json.dumps(a) and "RESUME.md" in json.dumps(a) for a in artifacts)
                    assert any(a["node"][0]=="svg" and a["node"][1]["viewBox"]=="0 0 200 90" for a in artifacts)
                    # No new allowed endpoint: the same known GET over XHR
                    # must archive; query and schema drift must be observable.
                    js("""const x=new XMLHttpRequest();x.open('GET','/backend-api/conversations/"""+CID+"""');x.responseType='json';x.send();""")
                    until(lambda:(current_live().get("acquisition",{}).get("network") or {}).get("counts",{}).get("xhr-seen",0)>0,"XHR transport observed")
                    until(lambda:archived() and archived()[-1]["messages"]["m0"]["parts"][0]["text"]=="Synthetic 日本語","XHR response durably queued and acknowledged")
                    count=len(archived())
                    js("""void fetch('/backend-api/conversations/"""+CID+"""?num_turns=12').then(r=>r.json());void fetch('/backend-api/conversations/"""+CID+"""?unknown=PRIVATE_QUERY').then(r=>r.json());""")
                    until(lambda:current_live().get("acquisition",{}).get("native",{}).get("lastRejection")=="schema","schema drift reported")
                    until(lambda:(current_live().get("acquisition",{}).get("network") or {}).get("counts",{}).get("query-rejected",0)>0,"query drift reported")
                    assert len(archived())==count
                    assert "PRIVATE_QUERY" not in json.dumps(current_live().get("acquisition",{}))
                    # Hansard Browser uses the singular detail URL and a
                    # mapping/current_node tree rather than paginated messages.
                    js("""void fetch('/backend-api/conversation/"""+CID+"""').then(r=>r.json());""")
                    tree=until(lambda:next((s for s in archived() if s["title"]=="Tree fixture"),None),"singular tree captured and durably acknowledged")
                    assert tree["coverage"]["activePath"]=="observed-complete"
                    assert tree["coverage"]["revisions"]=="partial"
                    assert tree["messages"][tree["activePath"][-1]]["parts"][0]["text"]=="## Tree answer\\n\\n**Native graph**"
                    assert tree["messages"][tree["revisions"][0]["paths"][0][0]]["parts"][0]["text"]=="Alternative branch"
                    print(json.dumps({"browser":browser,"pagination":"pass","networkOnly":"pass","outbox":"pass","liveWithoutDom":"pass","stream":"pass","anonymousSurface":"pass"}))
                except Exception:
                    log.seek(0);print(log.read()[-1500:]);raise
                finally:
                    if session:
                        try:request("DELETE",session)
                        except Exception:pass
                    driver.terminate();driver.wait(timeout=10)
    finally:server.shutdown()

if __name__=="__main__":main()
