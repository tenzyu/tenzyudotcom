"""Real Firefox acceptance for the local viewer. Fixtures contain synthetic data only."""
import json
from pathlib import Path
import select
import socket
import subprocess
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
CID = "00000000-0000-4000-8000-000000000009"
TIME = "2026-01-01T00:00:00.000Z"

def until(fn, label, seconds=30):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if fn():
            return
        time.sleep(.1)
    raise AssertionError(label)

def part(kind, text, availability="inline"):
    return dict(kind=kind,text=text,language=None,availability=availability)

def msg(role, *parts):
    return dict(providerId="",role=role,createdAt=TIME,parentProviderId=None,hasVersions=False,parts=parts)

def fixture(updated=False):
    rows = [
        msg("user",part("markdown","Fixture prompt https://github.com/backnotprop/pstack"),part("file",json.dumps(dict(id="file-test",name="sample.bin",mime="application/octet-stream",size=3)),"reference-only")),
        msg("assistant",part("tool-call",json.dumps(dict(tool="api_tool.call_tool",contentType="code",text=json.dumps(dict(path="/GitHub/link_fixture/fetch_file")),omitted=False)))),
        msg("tool",part("tool-result",json.dumps(dict(tool="api_tool.call_tool",contentType="code",text="Fixture result",omitted=False)))),
        msg("assistant",part("markdown","**Fixture answer**\n\n| Name | Value |\n| --- | --- |\n| Test | Pass |\n\n<card><text>README.md</text><text>RESUME.md</text><text>design-contract.md</text>{#each [] as v}<row><text>{v.f}</text></row>{/each}</card>"))
    ]
    if updated:
        rows.append(msg("assistant",part("markdown","New observed message")))
    messages = {}
    for i,m in enumerate(rows):
        m["providerId"] = str(i)
        messages["m"+str(i)] = m
    activity=msg("assistant",part("commentary","Activity preview "+("long activity text "*30)+"FULL ACTIVITY END"));activity["providerId"]="90";messages["m90"]=activity
    short=msg("user",part("markdown","N-"));short["providerId"]="91";messages["m91"]=short
    long=msg("user",part("markdown","long "*400));long["providerId"]="92";messages["m92"]=long
    return dict(schemaVersion=1,id="updated" if updated else "first",source=dict(provider="chatgpt",conversationId=CID),title="Fixture thread",createdAt=TIME,updatedAt="2026-01-02T00:00:00.000Z" if updated else TIME,exportedAt="2026-01-02T00:00:00.000Z" if updated else TIME,capture=dict(method="observed-network",freshness="unverified",rawRecordCount=len(rows)),coverage=dict(activePath="observed-complete",revisions="not-loaded",assets="unavailable"),messages=messages,activePath=list(messages),revisions=[])

def main():
    with tempfile.TemporaryDirectory(prefix="transcript-viewer-") as tmp:
        tmp=Path(tmp)
        downloads=tmp/"downloads";downloads.mkdir()
        def ingest(data):
            subprocess.run(["node","--input-type=module","-e",
                "import {writeObservation} from './product/packages/transcript-storage/src/index.mjs'; await writeObservation(process.argv[1],JSON.parse(process.argv[2]));",
                str(tmp),json.dumps(data)],cwd=ROOT.parents[2],check=True,timeout=30)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1",0)); port=sock.getsockname()[1]
        driver=subprocess.Popen(["geckodriver","--host","127.0.0.1","--port",str(port)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        server=subprocess.Popen(["node",str(ROOT/"src/cli.mjs"),str(tmp)],stdout=subprocess.PIPE,text=True)
        session=None
        def request(method,path,body=None):
            req=urllib.request.Request(f"http://127.0.0.1:{port}"+path,data=json.dumps(body).encode() if body is not None else None,method=method,headers={"Content-Type":"application/json"})
            with urllib.request.urlopen(req,timeout=30) as res:return json.load(res)["value"]
        def ready():
            try:return request("GET","/status").get("ready")
            except OSError:return False
        try:
            if not select.select([server.stdout],[],[],35)[0]:raise AssertionError("Viewer startup timeout")
            url=server.stdout.readline().strip()
            assert url.startswith("http://127.0.0.1:"),url
            until(ready,"geckodriver not ready")
            created=request("POST","/session",{"capabilities":{"alwaysMatch":{"browserName":"firefox","moz:firefoxOptions":{"args":["-headless"],"prefs":{"network.proxy.type":0,"browser.download.folderList":2,"browser.download.dir":str(downloads),"browser.helperApps.neverAsk.saveToDisk":"application/json","browser.download.useDownloadDir":True,"browser.download.always_ask_before_handling_new_types":False}}}}})
            session="/session/"+created["sessionId"]
            request("POST",session+"/window/rect",{"width":1366,"height":768})
            request("POST",session+"/url",{"url":url})
            def js(script):
                result=request("POST",session+"/execute/sync",{"script":script,"args":[]})
                fatal=request("POST",session+"/execute/sync",{"script":"return document.querySelector('[data-viewer-fatal]')?.textContent ?? null","args":[]})
                if fatal:raise AssertionError("Viewer render failure: "+fatal)
                return result
            until(lambda:js("return !!document.querySelector('.sidebar') && document.querySelector('.empty h2')?.textContent==='Select a conversation'"),"empty archive startup")
            ingest(fixture())
            until(lambda:js("return document.querySelector('.markdown strong')?.textContent==='Fixture answer'"),"rendered answer")
            assert js("return !document.querySelector('.date-label')")
            assert js("const a=document.querySelector('.message.user .markdown a');return a.href==='https://github.com/backnotprop/pstack' && a.target==='_blank' && a.rel==='noopener noreferrer'")
            assert js("const all=[...document.querySelectorAll('.message.user .message-body')],short=all.find(e=>e.textContent==='N-'),long=all.find(e=>e.textContent.startsWith('long long')),timeline=document.querySelector('.timeline').getBoundingClientRect(),s=short.getBoundingClientRect(),l=long.getBoundingClientRect();return s.width<80 && l.width>300 && Math.abs(s.right-l.right)<2 && l.width<=timeline.width")
            assert js("return document.querySelector('.table-scroll table td')?.textContent==='Test'")
            assert js("return document.querySelector('.viewport').scrollWidth<=document.querySelector('.viewport').clientWidth+1")
            assert js("return document.querySelector('.topbar').getBoundingClientRect().height + document.querySelector('.toolbar').getBoundingClientRect().height <= 80")
            assert js("return document.querySelector('.top-actions button[data-slot=button]') !== null")
            assert js("const e=document.querySelector('.activity-preview');return getComputedStyle(e).textOverflow==='ellipsis' && e.scrollWidth>e.clientWidth")
            assert js("return document.querySelector('.activity-toggle').getAttribute('aria-expanded')==='false'")
            js("document.querySelector('.activity-toggle').click()")
            until(lambda:js("return document.querySelector('.activity-content .markdown')?.textContent.includes('FULL ACTIVITY END')"),"activity expanded")
            js("document.querySelector('.activity-toggle').click()")
            until(lambda:js("return document.querySelector('.activity-toggle').getAttribute('aria-expanded')==='false'"),"activity collapsed again")
            assert js("const t=document.querySelector('[data-event-icon=tools]'),a=document.querySelector('[data-event-icon=activity]');return !!t && !!a && t.getAttribute('class')!==a.getAttribute('class')")
            assert js("return document.querySelector('.file-actions a[aria-label=\"Open original conversation\"]').href") == "https://chatgpt.com/c/"+CID
            js("document.querySelector('.organize-trigger').click()")
            until(lambda:js("return !!document.querySelector('.organization form')"),"organization popover opened")
            for selector,value in [(".organization input[placeholder='Project or collection']","Engineering/splitcast/Capture"),(".organization input[placeholder='research, active, engineering']","viewer, archive")]:
                element=request("POST",session+"/element",{"using":"css selector","value":selector})
                eid=element["element-6066-11e4-a52e-4f735466cecf"]
                request("POST",session+"/element/"+eid+"/value",{"text":value})
            js("document.querySelector('.organization form button[type=submit]').click()")
            until(lambda:js("return document.querySelector('.conversation-group summary')?.textContent.includes('Engineering')"),"group assignment")
            assert js("return document.querySelector('.thread-tags').textContent.includes('viewer')")
            assert js("return !!document.querySelector('[data-group-path=\"Engineering\"] [data-group-path=\"Engineering/splitcast\"] [data-group-path=\"Engineering/splitcast/Capture\"]')")
            js("document.querySelector('[aria-label=\"Add to favorites\"]').click()")
            until(lambda:js("return document.querySelector('.favorites .thread')?.textContent.includes('Fixture thread')"),"favorite added")
            assert js("return document.querySelector('[data-group-path=\"Engineering/splitcast/Capture\"] .thread').getBoundingClientRect().height <= 52")
            js("document.querySelector('.organize-trigger').click()")
            until(lambda:js("return !!document.querySelector('.organization form')"),"organization popover reopened")
            def edit(selector,value):
                element=request("POST",session+"/element",{"using":"css selector","value":selector})
                eid=element["element-6066-11e4-a52e-4f735466cecf"]
                request("POST",session+"/element/"+eid+"/clear",{})
                request("POST",session+"/element/"+eid+"/value",{"text":value})
            edit(".organization input[list='existing-groups']","Engineering")
            assert js("return Array.from(document.querySelectorAll('#existing-groups option')).some(o=>o.value==='Engineering/splitcast/Capture')")
            edit(".organization input[list='existing-tags']","archive, vie")
            until(lambda:js("return document.querySelector('.tag-suggestions button')?.textContent==='viewer'"),"tag completion")
            js("document.querySelector('.tag-suggestions button').click()")
            until(lambda:js("return document.querySelector('.organization input[list=existing-tags]').value==='archive, viewer, '"),"tag completion selected")
            js("document.querySelector('.organize-trigger').click()")
            assert js("return document.querySelector('[aria-label=\"Remove from favorites\"]').getAttribute('aria-pressed')==='true'")
            js("const f=document.querySelector('[aria-label=\"Filter by group\"]');f.value='group:Engineering';f.dispatchEvent(new Event('change',{bubbles:true}))")
            until(lambda:js("return !!document.querySelector('[data-group-path=\"Engineering/splitcast/Capture\"] .thread')"),"parent group filter")
            js("const f=document.querySelector('[aria-label=\"Filter by group\"]');f.value='';f.dispatchEvent(new Event('change',{bubbles:true}))")
            old=js("return document.querySelector('.sidebar').getBoundingClientRect().width")
            js("document.querySelector('.sidebar-resizer').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))")
            until(lambda:js("return document.querySelector('.sidebar').getBoundingClientRect().width")>old,"sidebar resize")
            until(lambda:js("return document.querySelector('.sidebar-resizer').getAttribute('aria-valuenow')")==str(int(old)+16),"sidebar value")
            assert js("return document.querySelectorAll('.work-group').length") == 1
            assert js("return document.querySelectorAll('.tool-detail').length") == 0
            assert js("return document.querySelector('.work-toggle').textContent.includes('1 tool call')") 
            js("document.querySelector('.work-toggle').click()")
            until(lambda:js("return document.querySelector('.tool-toggle')?.textContent.includes('GitHub / fetch_file')"),"tool operation label")
            js("document.querySelectorAll('.tool-toggle')[1].click()")
            until(lambda:js("return document.querySelector('.payload')?.textContent==='Fixture result'"),"lazy output")
            js("document.querySelector('.message-actions button:last-child').click()")
            until(lambda:js("return document.querySelector('dialog').open"),"inspector")
            js("document.querySelector('.inspector-head button:last-child').click()")
            js("Array.from(document.querySelectorAll('.filter-tabs button')).find(b=>b.textContent==='Reading').click()")
            until(lambda:js("return !document.querySelector('.work-group')"),"reading mode")
            js("Array.from(document.querySelectorAll('.filter-tabs button')).find(b=>b.textContent==='All').click()")
            until(lambda:js("return !!document.querySelector('.work-group')"),"all mode")
            # Explicit local file selection. No automatic provider fetch.
            sample=tmp/"sample.bin";sample.write_bytes(bytes([0,255,1]))
            element=request("POST",session+"/element",{"using":"css selector","value":"input[type=file]"})
            eid=element["element-6066-11e4-a52e-4f735466cecf"]
            request("POST",session+"/element/"+eid+"/value",{"text":str(sample)})
            until(lambda:js("return document.querySelector('.file-status')?.textContent.includes('Archived.')"),"attachment archive")
            frame=dict(session="00000000-0000-4000-8000-000000000001",sequence=1,conversationId=CID,title="Fixture thread",generating=True,source="observed-stream",rows=[dict(id="00000000-0000-4000-8000-000000000002",role="assistant",text="Streaming preview")])
            def live(data):
                subprocess.run(["node","--input-type=module","-e","import {putLiveFrame} from './product/packages/transcript-storage/src/live.mjs'; await putLiveFrame(process.argv[1],JSON.parse(process.argv[2]));",str(tmp),json.dumps(data)],cwd=ROOT.parents[2],check=True,timeout=30)
            live(frame)
            until(lambda:js("return !!document.querySelector('.live-list .thread')"),"live conversation available")
            js("document.querySelector('.live-heading').click()")
            until(lambda:js("return document.querySelector('.live-heading').getAttribute('aria-expanded')==='false'"),"live list collapsed")
            until(lambda:js("const p=document.querySelector('.live-content');return !p || p.hidden || p.getBoundingClientRect().height===0"),"live list consumes no space when collapsed")
            js("document.querySelector('.live-heading').click()")
            until(lambda:js("return document.querySelector('.live-heading').getAttribute('aria-expanded')==='true'"),"live list expanded")
            js("document.querySelector('.live-list .thread').click()")
            until(lambda:js("return document.querySelector('.timeline')?.textContent.includes('Streaming preview')"),"live preview received")
            assert js("return !!document.querySelector('.timeline') && document.body.textContent.includes('Fixture answer')")
            frame["sequence"]=2
            frame["rows"][0]["text"]="Streaming preview updated"
            live(frame)
            until(lambda:js("return document.querySelector('.timeline')?.textContent.includes('Streaming preview updated')"),"live preview increment")
            frame["sequence"]=3
            frame["rows"][0]["text"]="New observed message"
            frame["generating"]=False
            live(frame)
            until(lambda:js("return document.querySelector('.timeline')?.textContent.includes('New observed message')"),"pending in timeline")
            updated=fixture(True)
            updated["messages"]["m4"]["providerId"]=frame["rows"][0]["id"]
            ingest(updated)
            until(lambda:js("return document.querySelector('.timeline')?.textContent.includes('New observed message') && !document.querySelector('.timeline').textContent.includes('Live · not archived')"),"durable handoff")
            assert js("return document.querySelector('.timeline').textContent.split('New observed message').length===2")
            assert js("return !document.querySelector('.live-preview') && !document.querySelector('.live-surface')")
            # An anonymous rendered tail extends only an aligned archive suffix.
            updated["id"]="anchor"
            updated["exportedAt"]="2026-01-03T00:00:00.000Z"
            updated["updatedAt"]=updated["exportedAt"]
            for i,role,text in [(5,"user","test3"),(6,"assistant","test3 正常受信。")]:
                m=msg(role,part("markdown",text));m["providerId"]=str(i);updated["messages"]["m"+str(i)]=m;updated["activePath"].append("m"+str(i))
            ingest(updated)
            until(lambda:js("return document.querySelector('.timeline')?.textContent.includes('test3 正常受信。')"),"anchor committed")
            frame["sequence"]=4
            frame["rows"]=[]
            frame["source"]="observed-network"
            frame["renderedTail"]={"text":"test3\n\ntest3 正常受信。\n\ntest4\n\ntest4 正常受信。","truncated":False}
            live(frame)
            until(lambda:js("return document.querySelector('.unbound-tail')?.textContent.includes('test4 正常受信。')"),"anonymous aligned tail")
            updated["id"]="handoff"
            updated["exportedAt"]="2026-01-04T00:00:00.000Z"
            updated["updatedAt"]=updated["exportedAt"]
            for i,role,text in [(7,"user","test4"),(8,"assistant","test4 正常受信。")]:
                m=msg(role,part("markdown",text));m["providerId"]=str(i);updated["messages"]["m"+str(i)]=m;updated["activePath"].append("m"+str(i))
            ingest(updated)
            until(lambda:js("return document.querySelector('.timeline')?.textContent.includes('test4 正常受信。') && !document.querySelector('.unbound-tail')"),"anonymous tail handoff")
            assert js("return document.querySelector('.timeline').textContent.split('test4 正常受信。').length===2")
            assert js("return !!document.querySelector('.filter-tabs')")
            # Persist a rendered block against the exact source part. It must
            # replace the unresolved source and survive a viewer page reload.
            subprocess.run(["node","--input-type=module","-e",
                "import {writeObservation} from './product/packages/transcript-storage/src/index.mjs';import {presentationContext,storePresentation} from './product/packages/transcript-storage/src/presentation-store.mjs';const s=JSON.parse(process.argv[2]),d=process.argv[1];const {digest}=await writeObservation(d,s);const refs=await presentationContext(d,digest,'m3',0);await storePresentation(d,refs[0].reference,{version:1,node:['section',{},[['strong',{},['README.md']],['div',{},['RESUME.md']],['div',{},['design-contract.md']]]]});",
                str(tmp),json.dumps(updated)],cwd=ROOT.parents[2],check=True,timeout=30)
            until(lambda:js("return document.querySelector('.presentation-artifact')?.textContent.includes('README.md')"),"stored presentation replay")
            assert js("return !document.querySelector('.timeline').textContent.includes('{#each') && document.querySelector('.timeline').textContent.split('README.md').length===2")
            assert js("return document.querySelector('.viewport').scrollWidth<=document.querySelector('.viewport').clientWidth+1")
            # Store a response without a provider assistant identity; the user
            # observation is already committed. No source reload is involved.
            updated["id"]="unbound-turn"
            updated["exportedAt"]="2026-01-05T00:00:00.000Z"
            updated["updatedAt"]=updated["exportedAt"]
            user=msg("user",part("markdown","test5"));user["providerId"]="9"
            updated["messages"]["m9"]=user;updated["activePath"].append("m9")
            subprocess.run(["node","--input-type=module","-e",
                "import {writeObservation} from './product/packages/transcript-storage/src/index.mjs';import {putRenderedEvidence} from './product/packages/transcript-storage/src/rendered-evidence.mjs';const {digest}=await writeObservation(process.argv[1],JSON.parse(process.argv[2]));const r=await putRenderedEvidence(process.argv[1],{digest,messageId:'m9',rendered:'test5\\n\\ntest5 正常受信。'});if(!r.saved)throw Error('Not saved');",
                str(tmp),json.dumps(updated)],cwd=ROOT.parents[2],check=True,timeout=30)
            until(lambda:js("return document.querySelector('.unbound-tail')?.textContent.includes('Saved evidence') && document.querySelector('.unbound-tail').textContent.includes('test5 正常受信。')"),"durable response without source reload")
            request("POST",session+"/url",{"url":url})
            until(lambda:js("return document.querySelector('.conversation-group summary')?.textContent.includes('Engineering')"),"organization persisted")
            until(lambda:js("return document.querySelector('.unbound-tail')?.textContent.includes('test5 正常受信。')"),"rendered evidence survived viewer reload")
            # A recaptured structured observation supersedes its text-only
            # projection, with no fabricated provider assistant identity.
            def n(tag,children,attrs=None):return [tag,attrs or {},children]
            rich=n("section",[n("h2",["test5 正常受信。"]),n("div",[n("div",["Accepted 16"]),n("div",["Deferred 45"])],{"data-layout":"grid-2","data-surface":"card"}),n("table",[n("thead",[n("tr",[n("th",["Metric"]),n("th",["Count"])])]),n("tbody",[n("tr",[n("td",["Resources"]),n("td",["358"])])])]),n("p",[n("a",["Review"],{"href":"https://example.com/review"}),n("strong",[" verified"]),n("code",["abc123"])])])
            artifact={"version":1,"node":n("div",[n("p",["test4"]),n("p",["test4 正常受信。"]),n("p",["test5"]),rich])}
            old_frame={**frame,"sequence":5,"renderedTail":{"text":"test4\n\ntest4 正常受信。\n\ntest5\n\ntest5 正常受信。 (older observed version)","truncated":False}}
            # Use a fresh capture session: the old live lease must not affect
            # the durable mixed-format regression.
            old_frame["session"]="00000000-0000-4000-8000-000000000010"
            subprocess.run(["node","--input-type=module","-e",
                "import {putLiveFrame,LIVE_TTL} from './product/packages/transcript-storage/src/live.mjs';await putLiveFrame(process.argv[1],JSON.parse(process.argv[2]),Date.now()-LIVE_TTL-2000);",
                str(tmp),json.dumps(old_frame)],cwd=ROOT.parents[2],check=True,timeout=30)
            frame["sequence"]=6
            frame["renderedTail"]={"text":"", "truncated":False,"presentation":artifact}
            subprocess.run(["node","--input-type=module","-e",
                "import {putLiveFrame,LIVE_TTL} from './product/packages/transcript-storage/src/live.mjs';import {renderedSurfaceText} from './product/packages/transcript-core/src/rendered-surface.mjs';const f=JSON.parse(process.argv[2]);f.renderedTail.text=renderedSurfaceText(f.renderedTail.presentation);await putLiveFrame(process.argv[1],f,Date.now()-LIVE_TTL-1000);",
                str(tmp),json.dumps(frame)],cwd=ROOT.parents[2],check=True,timeout=30)
            until(lambda:js("return !!document.querySelector('.unbound-tail .structured-rendered h2') && document.querySelector('.unbound-tail .structured-rendered h2').textContent==='test5 正常受信。'"),"structured durable recovery replaces plain text")
            assert js("const t=document.querySelector('.unbound-tail .table-scroll table');return t.rows.length===2 && t.rows[1].cells.length===2 && t.rows[1].cells[1].textContent==='358'")
            until(lambda:js("return document.querySelector('.archive-completeness')?.textContent.includes('1 recovered') && document.querySelector('.archive-completeness').textContent.includes('1 turns have multiple versions')"),"shared completeness projection rendered")
            assert js("const e=document.querySelector('.unbound-tail .recovery-variants');return !!e && e.textContent.includes('older observed version')")
            assert js("return document.querySelector('.unbound-tail .message-meta').textContent.includes('2 observed versions')")
            assert js("const g=document.querySelector('.unbound-tail .rich-grid');return getComputedStyle(g).display==='grid' && g.children[0].getBoundingClientRect().top===g.children[1].getBoundingClientRect().top")
            assert js("const a=document.querySelector('.unbound-tail a');return a.href==='https://example.com/review' && a.rel==='noopener noreferrer'")
            assert js("return document.querySelector('.unbound-tail strong').textContent.includes('verified') && document.querySelector('.unbound-tail code').textContent==='abc123'")
            request("POST",session+"/url",{"url":url})
            until(lambda:js("return !!document.querySelector('.unbound-tail .table-scroll table')"),"structured response survives reload")
            updated["id"]="bound-turn"
            updated["exportedAt"]="2026-01-06T00:00:00.000Z"
            updated["updatedAt"]=updated["exportedAt"]
            assistant=msg("assistant",part("markdown","test5 正常受信。"));assistant["providerId"]="10"
            updated["messages"]["m10"]=assistant;updated["activePath"].append("m10")
            ingest(updated)
            until(lambda:js("return document.querySelector('.timeline')?.textContent.includes('test5 正常受信。') && !document.querySelector('.unbound-tail')"),"canonical response replaces rendered evidence")
            assert js("return document.querySelector('.timeline').textContent.split('test5 正常受信。').length===2")
            until(lambda:js("return document.querySelector('.sidebar').getBoundingClientRect().width")>old,"sidebar width persisted")
            until(lambda:js("return document.querySelector('.favorites .thread')?.textContent.includes('Fixture thread')"),"favorite persisted")
            until(lambda:js("return document.querySelector('.presentation-artifact')?.textContent.includes('README.md')"),"presentation persisted")
            # Partial GET after a branch change must keep the archived common
            # ancestry and replace the superseded branch, also after reload.
            partial={**updated,"id":"partial-branch","exportedAt":"2026-01-07T00:00:00.000Z","updatedAt":"2026-01-07T00:00:00.000Z","coverage":{**updated["coverage"],"activePath":"partial"},"activePath":["m7","m8"],"messages":{k:updated["messages"][k] for k in ["m7","m8"]}}
            for i,role,text in [(11,"user","Replacement branch prompt"),(12,"assistant","Replacement branch answer")]:
                m=msg(role,part("markdown",text));m["providerId"]=str(i);partial["messages"]["m"+str(i)]=m;partial["activePath"].append("m"+str(i))
            partial["capture"]={**partial["capture"],"rawRecordCount":len(partial["activePath"])}
            ingest(partial)
            until(lambda:js("return document.querySelector('.timeline')?.textContent.includes('Replacement branch answer')"),"partial branch rendered")
            assert js("const t=document.querySelector('.timeline').textContent;return t.includes('Fixture prompt') && t.includes('Fixture answer') && !t.includes('test5 正常受信。')")
            request("POST",session+"/url",{"url":url})
            until(lambda:js("const t=document.querySelector('.timeline')?.textContent;return t?.includes('Replacement branch answer') && t.includes('Fixture prompt')"),"recovered ancestry survives viewer reload")
            assert js("return !document.querySelector('.timeline').textContent.includes('test5 正常受信。')")
            assert js("return document.querySelector('.title-meta small').textContent.includes('Partial history')")
            # Select an original partial observation and a reading filter. The
            # primary download still exports the durable Merged view with tools.
            js("const p=document.querySelector('[aria-label=\"Conversation path\"]');p.value=p.options[p.options.length-1].value;p.dispatchEvent(new Event('change',{bubbles:true}))")
            until(lambda:js("return !document.querySelector('.timeline')?.textContent.includes('Fixture prompt')"),"original partial path selected")
            js("Array.from(document.querySelectorAll('.filter-tabs button')).find(b=>b.textContent==='Reading').click()")
            js("document.querySelector('[aria-label=\"Download merged JSON\"]').click()")
            output=downloads/(CID+"-merged.json")
            until(lambda:output.is_file() and output.stat().st_size>0 and not list(downloads.glob("*.part")),"merged JSON browser download")
            result=json.loads(output.read_text())
            assert result["format"]=="merged-conversation"
            events=[result["messages"][key] for key in result["activePath"]]
            assert events[0]["parts"][0]["text"].startswith("Fixture prompt")
            assert events[-1]["parts"][0]["text"]=="Replacement branch answer"
            assert any(p["kind"]=="tool-result" and json.loads(p["text"])["text"]=="Fixture result" for m in events for p in m["parts"])
            assert all("lazy" not in p for m in events for p in m["parts"])
            assert not any(m["providerId"] in ["9","10"] for m in events)
            # Failed auxiliary downloads/inspection must not hide readable history.
            js("window.savedFetch=window.fetch;window.fetch=(url,options)=>String(url).startsWith('/api/archive?')||String(url).startsWith('/api/conversation/export?')?Promise.resolve(new Response('Fixture read failure',{status:500})):window.savedFetch(url,options)")
            js("document.querySelector('[aria-label=\"Inspect archive JSON\"]').click()")
            until(lambda:js("return document.querySelector('dialog')?.open && document.querySelector('dialog').textContent.includes('Fixture read failure')"),"inspection failure reported")
            assert js("return !!document.querySelector('.timeline') && !document.querySelector('.empty h2')")
            js("document.querySelector('.inspector-head button:last-child').click()")
            js("document.querySelector('[aria-label=\"Download merged JSON\"]').click()")
            until(lambda:js("return document.querySelector('dialog')?.open && document.querySelector('dialog').textContent.includes('Fixture read failure')"),"download failure reported")
            assert js("return !!document.querySelector('.timeline') && !document.querySelector('.empty h2')")
            js("window.fetch=window.savedFetch;delete window.savedFetch;document.querySelector('.inspector-head button:last-child').click()")
            print(json.dumps({"nonfatalArchiveActions":"pass","mergedExport":"pass","mergedAncestry":"pass","organization":"pass","resize":"pass","firefox":"pass","markdown":"pass","activityGrouping":"pass","lazyToolOutput":"pass","readingMode":"pass","attachmentOnDemand":"pass","liveUpdate":"pass"}))
        finally:
            if session:
                try:request("DELETE",session)
                except Exception:pass
            for proc in (server,driver):
                proc.terminate()
                try:proc.wait(timeout=10)
                except subprocess.TimeoutExpired:proc.kill();proc.wait()
if __name__=="__main__":
    main()
