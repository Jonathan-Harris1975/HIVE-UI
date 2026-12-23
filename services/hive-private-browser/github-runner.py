"""Private, offline Chromium runtime. It has no real-site mode."""
import base64
import fcntl
import json
import os
import re
import selectors
import signal
import subprocess
import sys
import tempfile
import time
import threading
import queue
import secrets
import socketserver
import urllib.request
import urllib.error
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlsplit

DEVICE = """import fcntl,os,sys
originals=tuple(map(int,sys.argv[1:3]))
a,b=(fcntl.fcntl(fd,fcntl.F_DUPFD_CLOEXEC,10) for fd in originals)
os.dup2(a,3,inheritable=True); os.dup2(b,4,inheritable=True)
os.close(a); os.close(b)
for fd in originals:
    if fd not in (3,4): os.close(fd)
os.execv(sys.argv[3],sys.argv[3:])
"""
KEYS = {
    "Enter": 13, "Backspace": 8, "Delete": 46, "Tab": 9, "Escape": 27,
    "ArrowLeft": 37, "ArrowUp": 38, "ArrowRight": 39, "ArrowDown": 40, "Home": 36, "End": 35,
}
DEFAULT_VIEWPORT = (1024, 768)
MAX_FRAME = 1536 * 1024

class Browser:
    def __init__(self, home):
        source, self.to_browser = os.pipe()
        self.from_browser, sink = os.pipe()
        self.buffer = bytearray()
        self.seq = 0
        self.session = None
        self.fill_ticket = None
        self.viewport = DEFAULT_VIEWPORT
        self.phase = "browser-native-start"
        exe = "/usr/lib/chromium/chromium"
        self.process = subprocess.Popen(
            [sys.executable, "-c", DEVICE, str(source), str(sink), exe,
             "--headless", "--no-first-run", "--disable-dev-shm-usage", "--disable-gpu",
             "--disable-background-networking", "--disable-quic", "--allow-chrome-scheme-url",
             "--remote-debugging-pipe", "--window-size=1024,768",
             "--disable-quic", "--proxy-server=http://127.0.0.1:3128", "--proxy-bypass-list=<-loopback>", "--user-data-dir="+home+"/profile"],
             env=dict(os.environ, HOME=home), pass_fds=(source,sink), start_new_session=True,
             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        os.close(source)
        os.close(sink)
    def raw(self, method, arg=None, active=False):
        self.seq += 1
        ident = self.seq
        frame = {"id": ident, "method": method, "params": arg or {}}
        if active:
            frame["sessionId"] = self.session
        data = json.dumps(frame,separators=(",",":")).encode() + b"\0"
        if len(data) > 4096 or os.write(self.to_browser,data) != len(data):
            raise RuntimeError("oversize")
        deadline = time.monotonic() + {'Page.navigate':15, 'Page.captureScreenshot':6}.get(method,2.3)
        with selectors.DefaultSelector() as select:
            select.register(self.from_browser,selectors.EVENT_READ)
            while time.monotonic() < deadline:
                while 0 in self.buffer:
                    idx = self.buffer.index(0)
                    value = json.loads(self.buffer[:idx])
                    del self.buffer[:idx+1]
                    if value.get("id") == ident:
                        if "error" in value:
                            raise RuntimeError("browser")
                        return value["result"]
                if not select.select(max(0,deadline-time.monotonic())):
                    break
                chunk = os.read(self.from_browser,65536)
                if not chunk:
                    break
                self.buffer.extend(chunk)
                if len(self.buffer) > 3_000_000:
                    break
            raise RuntimeError("interrupted")
    def tab(self, method, arg=None):
        return self.raw(method,arg,True)
    def eval_fixture(self, expr):
        value = self.tab("Runtime.evaluate",{"expression":expr,"returnByValue":True})
        if "exceptionDetails" in value:
            return None
        return value["result"].get("value")
    def wait_fixture(self, expr, test):
        end = time.monotonic()+7
        while time.monotonic() < end:
            if test(self.eval_fixture(expr)):
                return
            time.sleep(.12)
        raise RuntimeError("fixture")
    def start(self):
        self.phase = "devtools-pipe"
        self.raw("Browser.getVersion")
        t=self.raw("Target.createTarget",{"url":"about:blank"})["targetId"]
        self.session=self.raw("Target.attachToTarget",{"targetId":t,"flatten":True})["sessionId"]
        self.phase = "renderer-sandbox"
        self.tab("Page.enable")
        self.tab("Page.navigate",{"url":"chrome://sandbox/"})
        def healthy(diag):
            return isinstance(diag,str) and all(item in " ".join(diag.lower().split()) for item in
                ("pid namespaces yes","network namespaces yes","seccomp-bpf sandbox yes","you are adequately sandboxed"))
        self.wait_fixture("document.body?.innerText || ''", healthy)
        self.raw("Target.closeTarget",{"targetId":t})
        context=self.raw("Target.createBrowserContext",{"disposeOnDetach":True})["browserContextId"]
        login_target=self.raw("Target.createTarget",{"url":"about:blank","browserContextId":context})["targetId"]
        self.session=self.raw("Target.attachToTarget",{"targetId":login_target,"flatten":True})["sessionId"]
        self.tab("Page.enable")
        self.set_viewport(*self.viewport)
        self.phase = "deny-downloads"
        self.raw("Browser.setDownloadBehavior",{"behavior":"deny","browserContextId":context})
        self.phase = "deny-file-chooser"
        self.tab("Page.setInterceptFileChooserDialog",{"enabled":True})
        if PUBLIC:
            self.tab("Page.navigate",{"url":"data:text/html,%3Ctitle%3EPrivate%20browser%20ready%3C/title%3E%3Ch1%3EEnter%20a%20public%20HTTPS%20address%20above%3C/h1%3E"})
            self.wait_fixture("document.title",lambda title:title=="Private browser ready")
            return
        self.phase = "github-navigation"
        nav=self.tab("Page.navigate",{"url":"https://github.com/login"})
        if nav.get("errorText"):
            err=nav.get("errorText","")
            self.phase=err if re.fullmatch(r"net::ERR_[A-Z0-9_]{1,48}",err) else "github-browser-error"
            raise RuntimeError("navigation")
        self.phase = "github-form"
        self.wait_fixture("location.origin==='https://github.com' && !!document.querySelector('input[name=login]') && !!document.querySelector('input[type=password]')",lambda ok:ok is True)
    def set_viewport(self,width,height):
        self.tab("Emulation.setDeviceMetricsOverride",{
            "width":width,"height":height,"screenWidth":width,"screenHeight":height,
            "deviceScaleFactor":1,"mobile":False,
        })
        self.viewport=(width,height)

    def resize(self,data):
        if not PUBLIC or type(data) is not dict or set(data)!={"width","height"}:
            raise ValueError("viewport")
        w,h=data["width"],data["height"]
        if type(w) is not int or type(h) is not int or not (280<=w<=1024 and 220<=h<=768):
            raise ValueError("viewport")
        if (w,h)!=self.viewport:
            self.set_viewport(w,h)

    def navigate(self, data):
        if type(data) is not dict or set(data) != {"url"} or type(data["url"]) is not str:
            raise ValueError("destination")
        raw=data["url"]
        if not raw or len(raw.encode())>512 or "\\" in raw or any(ord(char)<=32 or ord(char)==127 for char in raw):
            raise ValueError("destination")
        u=urlsplit(raw)
        if u.scheme!="https" or not u.hostname or u.username or u.password or u.port not in (None,443):
            raise ValueError("destination")
        if PUBLIC and not valid(u.hostname.lower()):
            raise ValueError("destination")
        if not PUBLIC and u.netloc.lower() not in ("github.com","github.com:443"):
            raise ValueError("destination")
        previous=self.tab("Page.getFrameTree")["frameTree"]["frame"].get("url","")
        nav=self.tab("Page.navigate",{"url":raw})
        if nav.get("errorText"):
            raise ValueError("navigation")
        deadline=time.monotonic()+6
        while time.monotonic()<deadline:
            frame=self.tab("Page.getFrameTree")["frameTree"]["frame"]
            current=frame.get("url","")
            destination=urlsplit(current)
            host=destination.hostname or ""
            if not frame.get("unreachableUrl") and destination.scheme=="https" and (valid(host) if PUBLIC else host=="github.com"):
                if current == raw or (current != previous and (PUBLIC or (destination.path or "/") == (u.path or "/"))):
                    return
            time.sleep(.16)
        raise ValueError("unconfirmed navigation")

    def text_field(self):
        self.fill_ticket=None
        top=self.tab("Page.getFrameTree")["frameTree"]["frame"]["id"]
        context=self.tab("Page.createIsolatedWorld",{"frameId":top,"worldName":"HIVE approved text"})["executionContextId"]
        js=r"""(()=>{
          const field = document.activeElement;
          const safe = (el) => {
            if (!el || !el.isConnected || el.disabled || el.readOnly || el.getClientRects().length===0) return false;
            if (!(el instanceof HTMLTextAreaElement) && !(el instanceof HTMLInputElement && ["search","text"].includes(el.type))) return false;
            if (!["","off"].includes(el.autocomplete.toLowerCase())) return false;
            const label=Array.from(el.labels||[]).map(node=>node.innerText).join(" ");
            const hint=[document.title,location.pathname,el.name,el.id,el.placeholder,el.getAttribute("aria-label"),label].join(" ");
            return !/password|passcode|\bpin\b|one.time|otp|login|log.in|sign.in|verification|2fa|mfa|credential|secret|token|card|payment|bank|security code|account number|user.?name|email|cvv|ssn|api.?key/i.test(hint);
          };
          if(location.protocol!=="https:" || !safe(field))return null;
          const href=location.href;
          const label=(Array.from(field.labels||[]).map(node=>node.innerText).join(" ")||field.getAttribute("aria-label")||field.placeholder||field.name||"Text field").trim().slice(0,80);
          globalThis.hiveApprovedText=(text)=>{
            if(location.href!==href || document.activeElement!==field || !safe(field))return false;
            const from=field.selectionStart,to=field.selectionEnd;
            if(typeof from!=="number" || typeof to!=="number")return false;
            if(field.maxLength>=0 && field.value.length-to+from+text.length>field.maxLength)return false;
            field.setRangeText(text,from,to,"end");
            field.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:text}));
            return true;
          };
          return {origin:location.origin,label};
        })()"""
        result=self.tab("Runtime.evaluate",{"expression":js,"contextId":context,"returnByValue":True})
        value=result.get("result",{}).get("value") if not result.get("exceptionDetails") else None
        if type(value) is not dict or set(value)!={"origin","label"}:
            raise ValueError("No approved text field")
        ticket=secrets.token_hex(24)
        self.fill_ticket=(ticket,context,time.monotonic()+35)
        return {"ticket":ticket,**value}

    def fill_text(self,data):
        prior=self.fill_ticket
        self.fill_ticket=None
        if not PUBLIC or not prior or type(data) is not dict or set(data)!={"ticket","text"}:
            raise ValueError("No approval")
        ticket,context,deadline=prior
        text=data["text"]
        if type(data["ticket"]) is not str or not secrets.compare_digest(ticket,data["ticket"]) or time.monotonic()>=deadline:
            raise ValueError("Approval expired")
        if type(text) is not str or not text.strip() or len(text.encode())>600 or re.search(r"[\x00-\x09\x0b-\x1f\x7f]",text):
            raise ValueError("Text rejected")
        js="typeof globalThis.hiveApprovedText==='function' && globalThis.hiveApprovedText("+json.dumps(text)+")"
        result=self.tab("Runtime.evaluate",{"expression":js,"contextId":context,"returnByValue":True})
        if result.get("exceptionDetails") or result.get("result",{}).get("value") is not True:
            raise ValueError("Field changed")

    def excerpt(self,data):
        if not PUBLIC or type(data) is not dict or set(data)!={"x","y"}:
            raise ValueError("excerpt")
        x,y=data["x"],data["y"]
        if type(x) is not int or type(y) is not int or not (0<=x<self.viewport[0] and 0<=y<self.viewport[1]):
            raise ValueError("position")
        guard='input,textarea,select,button,form,[contenteditable],[role="textbox"],[role="button"],[hidden],[aria-hidden="true"]'
        js="""(([x,y],guard)=>{
          const hit=document.elementFromPoint(x,y);
          if(location.protocol!=="https:" || !hit || hit.closest(guard))return "";
          const block=hit.closest("p,li,blockquote,h1,h2,h3,h4,h5,h6,td,th,pre,figcaption");
          if(!block || block.closest(guard) || block.querySelector(guard))return "";
          return (block.innerText||"").trim().slice(0,500);
        })("""+json.dumps([x,y])+","+json.dumps(guard)+")"
        top=self.tab("Page.getFrameTree")["frameTree"]["frame"]["id"]
        world=self.tab("Page.createIsolatedWorld",{"frameId":top,"worldName":"HIVE excerpt"})
        result=self.tab("Runtime.evaluate",{"expression":js,"contextId":world["executionContextId"],"returnByValue":True})
        value=result.get("result",{}).get("value") if not result.get("exceptionDetails") else None
        if type(value) is not str or not value or len(value.encode())>1800:
            raise ValueError("excerpt unavailable")
        return value

    def input(self, data):
        if type(data) is not dict:
            raise ValueError("input")
        k=data.get("kind")
        def position(names):
            return set(data)==set(names) and type(data["x"]) is int and type(data["y"]) is int and 0<=data["x"]<self.viewport[0] and 0<=data["y"]<self.viewport[1]
        if k=="click" and position(("kind","x","y")):
            for action in ("mousePressed","mouseReleased"):
                self.tab("Input.dispatchMouseEvent",{"type":action,"x":data["x"],"y":data["y"],"button":"left","clickCount":1})
        elif k=="scroll" and position(("kind","x","y","dy")) and type(data["dy"]) is int and -1200<=data["dy"]<=1200:
            self.tab("Input.dispatchMouseEvent",{"type":"mouseWheel","x":data["x"],"y":data["y"],"deltaX":0,"deltaY":data["dy"]})
        elif k=="text" and set(data)=={"kind","text"} and type(data["text"]) is str and 0<len(data["text"].encode())<=256 and not re.search(r"[\x00-\x1f\x7f]",data["text"]):
            self.tab("Input.insertText",{"text":data["text"]})
        elif k=="key" and set(data)=={"kind","key"} and type(data["key"]) is str and data["key"] in KEYS:
            key=data["key"]
            for action in ("keyDown","keyUp"):
                self.tab("Input.dispatchKeyEvent",{"type":action,"key":key,"code":key,"windowsVirtualKeyCode":KEYS[key]})
        else:
            raise ValueError("input")
    def frame(self):
        capture={"format":"png","captureBeyondViewport":False,"optimizeForSpeed":True}
        png=base64.b64decode(self.tab("Page.captureScreenshot",capture)["data"],validate=True)
        if not 24<len(png)<=MAX_FRAME or not png.startswith(b"\x89PNG\r\n\x1a\n"):
            raise RuntimeError("frame")
        dimensions=(int.from_bytes(png[16:20],"big"),int.from_bytes(png[20:24],"big"))
        if dimensions!=self.viewport:
            raise RuntimeError("stale frame")
        return png
    def stop(self):
        os.close(self.to_browser)
        os.close(self.from_browser)
        if self.process.poll() is None:
            os.killpg(self.process.pid,signal.SIGTERM)
            try:
                self.process.wait(timeout=1)
            except subprocess.TimeoutExpired:
                os.killpg(self.process.pid,signal.SIGKILL)
                self.process.wait(timeout=2)

PUBLIC=os.environ.pop("HIVE_BROWSER_PUBLIC_HTTPS","off")=="on"
PUBLIC_URL="http://hive-public-relay.test"
URL="http://hive-browser-link.test/exchange"
TOKEN=os.environ.pop("HIVE_BROWSER_RELAY_TOKEN")
LEASE=os.environ.pop("HIVE_BROWSER_RELAY_LEASE")
LIMIT=5242880
RELAY_STATE="not-contacted"
ALLOWED={
    b"github.com:443": (0,12),
    b"github.githubassets.com:443": (12,20),
    b"avatars.githubusercontent.com:443": (20,24),
}
slots={}
for host,(lo,hi) in ALLOWED.items():
    parts=queue.Queue()
    for index in range(lo,hi):parts.put(index)
    slots[host]=parts

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*unused):return None

def read_header(sock):
    message=bytearray()
    while not message.endswith(b"\r\n\r\n"):
        line=sock.recv(1)
        if not line or len(message)>=8192:raise OSError("request")
        message.extend(line)
    return bytes(message).split(b"\r\n",1)[0]

class OnlyGitHub(socketserver.BaseRequestHandler):
    def handle(self):
        global RELAY_STATE
        RELAY_STATE="not-contacted"
        self.request.settimeout(40)
        buffer=queue.Queue(32)
        try:
            prefix=read_header(self.request)
            tokens=prefix.split(b" ")
            if len(tokens)!=3 or tokens[0]!=b"CONNECT" or tokens[1].lower() not in ALLOWED:
                self.request.sendall(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
                return
            try:slot=slots[tokens[1].lower()].get_nowait()
            except queue.Empty:
                self.request.sendall(b"HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");return
            RELAY_STATE="connect-accepted"
            self.request.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            def upstream():
                total=0
                try:
                    while total<LIMIT:
                        data=self.request.recv(8192)
                        if not data:break
                        buffer.put(data,timeout=2)
                        total+=len(data)
                except (OSError,queue.Full):pass
            threading.Thread(target=upstream,daemon=True).start()
            endpoint=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
            seq=0
            expires=time.monotonic()+295
            received=0
            while time.monotonic()<expires:
                try:data=buffer.get(timeout=.08)
                except queue.Empty:data=b""
                r=urllib.request.Request(URL,data=b"\x01"+data if data else b"\x00",
                    headers={"X-Hive-Relay-Token":TOKEN,"X-Hive-Relay-Seq":str(seq),"X-Hive-Relay-Slot":str(slot),"X-Hive-Relay-Lease":LEASE,"Content-Type":"application/octet-stream"},method="POST")
                with endpoint.open(r,timeout=3) as reply:
                    RELAY_STATE="upstream-bytes"
                    payload=reply.read(8193)
                    received+=len(payload)
                    if len(payload)>8192 or received>LIMIT:return
                    if payload:self.request.sendall(payload)
                seq+=1
        except urllib.error.HTTPError as e:
            RELAY_STATE="relay-http-"+str(e.code)
        except (OSError,ValueError):RELAY_STATE="relay-io-error"


PROXY_BYTES=8388608
NAME=re.compile(r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})\Z")
REJECT_SUFFIXES=frozenset(("arpa","test","localhost","local","internal","localdomain","invalid","example","onion","lan","corp","home"))

def valid(host):
    return NAME.fullmatch(host) and host.rsplit(".",1)[-1] not in REJECT_SUFFIXES
class PublicHTTPS(socketserver.BaseRequestHandler):
    def handle(self):
        global RELAY_STATE
        RELAY_STATE="not-contacted"
        self.request.settimeout(25)
        buffer=queue.Queue(32)
        closed=threading.Event()
        id=secrets.token_hex(16)
        endpoint=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
        forwarded=False
        host=""
        seq=0
        try:
            parts=read_header(self.request).split(b" ")
            target=parts[1].split(b":") if len(parts)==3 else []
            if len(target)==2:
                host=target[0].decode("ascii").lower()
            if len(parts)!=3 or parts[0]!=b"CONNECT" or len(target)!=2 or target[1]!=b"443" or not valid(host):
                self.request.sendall(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
                return
            RELAY_STATE="connect-accepted"
            self.request.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            def upstream():
                sent=0
                try:
                    while sent<PROXY_BYTES:
                        data=self.request.recv(8192)
                        if not data:break
                        buffer.put(data,timeout=2)
                        sent+=len(data)
                except (OSError,queue.Full):pass
                finally:closed.set()
            threading.Thread(target=upstream,daemon=True).start()
            expiry=time.monotonic()+288
            received=0
            while time.monotonic()<expiry and not closed.is_set():
                try:part=buffer.get(timeout=.09)
                except queue.Empty:
                    if seq==0:continue
                    part=b""
                req=urllib.request.Request(PUBLIC_URL+"/exchange",data=b"\x01"+part if part else b"\x00",
                    headers={"X-Hive-Relay-Token":TOKEN,"X-Relay-Connection":id,"X-Relay-Sequence":str(seq),"X-Relay-Host":host,"Content-Type":"application/octet-stream"},method="POST")
                forwarded=True
                with endpoint.open(req,timeout=5.5) as reply:
                    if reply.status==204:break
                    payload=reply.read(8193)
                    received+=len(payload)
                    if len(payload)>8192 or received>PROXY_BYTES:return
                    if payload:
                        self.request.sendall(payload)
                        RELAY_STATE="upstream-bytes"
                seq+=1
        except urllib.error.HTTPError as error:
            RELAY_STATE="relay-http-"+str(error.code)
        except (OSError,ValueError,UnicodeError):
            RELAY_STATE="relay-io-error"
        finally:
            if forwarded:
                req=urllib.request.Request(PUBLIC_URL+"/close",data=b"\x00",
                    headers={"X-Hive-Relay-Token":TOKEN,"X-Relay-Connection":id,"X-Relay-Sequence":str(seq),"X-Relay-Host":host,"Content-Type":"application/octet-stream"},method="POST")
                try:
                    with endpoint.open(req,timeout=1):pass
                except (OSError,urllib.error.URLError):pass

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*unused):
        return
    def setup(self):
        super().setup()
        self.connection.settimeout(2.0)
    def reply(self,status, body=b"", media="image/png"):
        self.send_response(status)
        self.send_header("Cache-Control","no-store")
        if self.path in ("/ready","/navigate"):
            self.send_header("X-Browser-Stage",self.server.browser.phase)
            self.send_header("X-Relay-Stage",RELAY_STATE)
        if body:
            self.send_header("Content-Type",media)
        self.send_header("Content-Length",str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)
    def do_GET(self):
        if self.path == "/ready":
            self.reply(204 if self.server.ready else 409 if self.server.failed else 503)
        elif not self.server.ready:self.reply(503)
        elif self.path == "/frame":
            try:
                self.reply(200,self.server.browser.frame())
            except (RuntimeError,OSError,ValueError,KeyError):
                self.reply(502)
        else:
            self.reply(404)
    def do_POST(self):
        if not self.server.ready:self.reply(503);return
        if self.path not in ("/input","/navigate","/resize","/excerpt","/draft-field","/draft-fill"):
            self.reply(404)
            return
        try:
            raw=self.headers.get("Content-Length","")
            if self.headers.get("Content-Type")!="application/json" or not re.fullmatch(r"[1-9]\d{0,3}",raw) or int(raw)>1024:
                raise ValueError("length")
            data=json.loads(self.rfile.read(int(raw)))
            if self.path=="/draft-field":
                if not PUBLIC or type(data) is not dict or data:raise ValueError("payload")
                target=self.server.browser.text_field()
                self.reply(200,json.dumps(target,ensure_ascii=False).encode(),"application/json")
                return
            if self.path=="/draft-fill":
                self.server.browser.fill_text(data)
                self.reply(204)
                return
            if self.path=="/excerpt":
                text=self.server.browser.excerpt(data)
                self.reply(200,json.dumps({"text":text},ensure_ascii=False).encode(),"application/json")
                return
            if self.path=="/navigate":self.server.browser.navigate(data)
            elif self.path=="/resize":self.server.browser.resize(data)
            else:self.server.browser.input(data)
            self.reply(204)
        except (ValueError,TypeError):
            self.reply(400)
        except (RuntimeError,OSError,KeyError):
            self.reply(502)

if __name__=="__main__":
    if os.getuid()!=1000 or len(sys.argv)!=1:
        sys.exit(2)
    handler=PublicHTTPS if PUBLIC else OnlyGitHub
    with socketserver.ThreadingTCPServer(("127.0.0.1",3128),handler) as proxy_server, tempfile.TemporaryDirectory(prefix="hive-browser-session-") as home:
        threading.Thread(target=proxy_server.serve_forever,daemon=True).start()
        browser=Browser(home)
        try:
            with HTTPServer(("0.0.0.0",3001),Handler) as http:
                http.browser=browser
                http.ready=False
                http.failed=False
                def startup():
                    try:
                        browser.start()
                        http.ready=True
                    except (OSError,RuntimeError,ValueError,KeyError,TypeError):
                        http.failed=True
                threading.Thread(target=startup,daemon=True).start()
                http.serve_forever()
        finally:
            browser.stop()
