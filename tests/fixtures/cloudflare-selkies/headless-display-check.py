import base64
import json
import os
import selectors
import subprocess
import sys
import tempfile
import time
from urllib.parse import quote

CHROMIUM = "/usr/lib/chromium/chromium"
HTML = """<!doctype html><title>HIVE isolated browser</title>
<label for="entry">Synthetic value</label><input id="entry">
<button id="apply" onclick="document.querySelector('output').textContent=document.querySelector('input').value">Apply</button>
<output></output>"""
DEADLINE = time.monotonic() + 22
CHILD = """import fcntl,os,sys
a,b=map(int,sys.argv[1:3])
# Duplicate both descriptors before replacing either conventional target.
originals=(a,b)
a,b=(fcntl.fcntl(fd,fcntl.F_DUPFD_CLOEXEC,10) for fd in (a,b))
os.dup2(a,3,inheritable=True); os.dup2(b,4,inheritable=True)
os.close(a);os.close(b)
for fd in originals:
    if fd not in (3,4): os.close(fd)
os.execv(sys.argv[3],sys.argv[3:])
"""

def run(home):
    read_in, write_in = os.pipe()
    read_out, write_out = os.pipe()
    flags = [
        "--headless", "--disable-dev-shm-usage", "--disable-gpu",
        "--disable-background-networking", "--no-first-run",
        "--remote-debugging-pipe", "--allow-chrome-scheme-url", "--window-size=1024,768",
        "--user-data-dir=" + home + "/profile",
    ]
    env = dict(os.environ, HOME=home)
    p = subprocess.Popen([sys.executable,"-c",CHILD,str(read_in),str(write_out),CHROMIUM,*flags],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        pass_fds=(read_in,write_out), start_new_session=True, env=env)
    os.close(read_in)
    os.close(write_out)
    stage = "devtools-startup-unverified"
    seq = 0
    data = bytearray()

    def call(method, params=None, session=None):
        nonlocal seq
        seq += 1
        frame = {"id":seq,"method":method,"params":params or {}}
        if session:
            frame["sessionId"] = session
        packet = json.dumps(frame,separators=(",",":")).encode() + b"\x00"
        os.write(write_in,packet)
        with selectors.DefaultSelector() as selector:
            selector.register(read_out, selectors.EVENT_READ)
            while time.monotonic() < DEADLINE:
                while 0 in data:
                    idx = data.index(0)
                    frame = json.loads(data[:idx])
                    del data[:idx+1]
                    if frame.get("id") == seq:
                        if "error" in frame:
                            raise RuntimeError("devtools command failed")
                        return frame["result"]
                if not selector.select(max(0,DEADLINE-time.monotonic())):
                    break
                chunk = os.read(read_out, 65536)
                if not chunk:
                    raise RuntimeError("devtools closed")
                data.extend(chunk)
                if len(data) > 3_000_000:
                    raise RuntimeError("message too large")
            raise TimeoutError("devtools timeout")

    try:
        call("Browser.getVersion")
        stage = "fixture-navigation-unverified"
        t = call("Target.createTarget",{"url":"about:blank"})["targetId"]
        s = call("Target.attachToTarget",{"targetId":t,"flatten":True})["sessionId"]
        def invoke(method, args=None):
            return call(method,args,s)
        def js(expr):
            reply=invoke("Runtime.evaluate",{"expression":expr,"returnByValue":True})
            if "exceptionDetails" in reply:
                raise RuntimeError("fixture exception")
            return reply["result"].get("value")
        invoke("Page.enable")
        d = invoke("Page.navigate",{"url":"data:text/html,"+quote(HTML)})
        if d.get("errorText"):
            raise RuntimeError("fixture navigation failed")
        while time.monotonic() < DEADLINE:
            if js("document.title==='HIVE isolated browser' && !!document.querySelector('output')"):
                break
            time.sleep(.1)
        else:
            raise TimeoutError("fixture not ready")
        stage = "fixture-control-unverified"
        def click(selector):
            coords=js("(()=>{let r=document.querySelector("+json.dumps(selector)+").getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()")
            for kind in ["mousePressed","mouseReleased"]:
                invoke("Input.dispatchMouseEvent",{"type":kind,"x":coords[0],"y":coords[1],"button":"left","clickCount":1})
        click("#entry")
        invoke("Input.insertText",{"text":"SYNTHETIC-347"})
        click("#apply")
        if js("document.querySelector('output').textContent") != "SYNTHETIC-347":
            raise RuntimeError("interaction not confirmed")
        stage = "frame-capture-unverified"
        png=base64.b64decode(invoke("Page.captureScreenshot",{"format":"png","captureBeyondViewport":False})["data"],validate=True)
        if len(png)<1024 or not png.startswith(b"\x89PNG\r\n\x1a\n"):
            raise RuntimeError("invalid frame")
        invoke("Page.navigate",{"url":"chrome://sandbox/"})
        stage = "sandbox-status-unverified"
        while time.monotonic() < DEADLINE:
            diag=js("document.body?.innerText || ''")
            text=" ".join(diag.lower().split()) if isinstance(diag,str) else ""
            if all(x in text for x in ("pid namespaces yes","network namespaces yes","seccomp-bpf sandbox yes","you are adequately sandboxed")):
                stage="headless-sandboxed-screen-input-verified"
                break
            time.sleep(.1)
    except (OSError, RuntimeError, TimeoutError, ValueError, KeyError, TypeError):
        pass
    finally:
        os.close(write_in)
        os.close(read_out)
        if p.poll() is None:
            import signal
            os.killpg(p.pid,signal.SIGTERM)
            try:
                p.wait(timeout=1)
            except subprocess.TimeoutExpired:
                os.killpg(p.pid,signal.SIGKILL)
                p.wait(timeout=2)
    return stage

if os.getuid() != 1000 or len(sys.argv) != 1:
    sys.exit(2)
with tempfile.TemporaryDirectory(prefix="hive-offline-cdp-") as home:
    result = run(home)
    print(result)
    sys.exit(0 if result == "headless-sandboxed-screen-input-verified" else 1)
