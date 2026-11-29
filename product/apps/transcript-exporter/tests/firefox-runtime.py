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
BODY = json.dumps({"conversation_id":CID,"title":"Fixture","current_node":MID,
    "create_time":1,"update_time":2,"messages":[{"id":MID,"author":{"role":"user"},"channel":None,
    "recipient":"all","content":{"content_type":"text","parts":["Synthetic 日本語"]},"metadata":{}}],
    "page_info":{"start_cursor":MID,"end_cursor":MID,"has_previous_page":False,"has_next_page":False}},
    ensure_ascii=False).encode()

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
            if self.path.startswith("/backend-api/conversations/"):
                body=BODY; mime="application/json"
            else:
                body=('<title>Fixture</title><main><div data-message-id="'+MID+
                    '" data-message-author-role="user">Synthetic 日本語</div></main>').encode()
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
            xpi=tmp/"fixture.xpi"
            manifest=json.loads((ROOT/"dist/manifest.json").read_text())
            assert manifest["permissions"]==["downloads","storage","nativeMessaging","webRequest","webRequestBlocking","https://chatgpt.com/*"]
            manifest["permissions"][-1]="http://127.0.0.1/*"
            manifest["content_scripts"][0]["matches"]=["http://127.0.0.1/*"]
            with zipfile.ZipFile(xpi,"w") as z:
                z.writestr("manifest.json",json.dumps(manifest))
                for path in (ROOT/"dist").iterdir():
                    if path.name=="manifest.json" or not path.is_file():continue
                    if path.suffix==".js":
                        z.writestr(path.name,path.read_text().replace("https://chatgpt.com",origin))
                    else:z.write(path,path.name)
            with open(tmp/"driver.log","w+") as log:
                driver=subprocess.Popen(["geckodriver","--host","127.0.0.1","--port","4445"],stdout=log,stderr=log)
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
                    files=until(lambda:list(downloads.rglob("*.json")),"JSON downloaded")
                    snapshot=json.loads(files[0].read_text())
                    assert snapshot["coverage"]["activePath"]=="partial"
                    assert snapshot["messages"]["m0"]["parts"][0]["text"]=="Synthetic 日本語"
                    js("document.querySelectorAll('.transcript-export-controls button')[1].click()")
                    html=until(lambda:list(downloads.rglob("*.html")),"HTML downloaded")
                    assert "Synthetic 日本語" in html[0].read_text()
                    print(json.dumps({"firefox":created["capabilities"].get("browserVersion"),"visibleJson":"pass","derivedHtml":"pass"}))
                except Exception:
                    log.seek(0);print(log.read()[-5000:]);raise
                finally:
                    if session:
                        try:request("DELETE",session)
                        except Exception:pass
                    driver.terminate();driver.wait(timeout=10)
    finally:server.shutdown()

if __name__=="__main__":main()
