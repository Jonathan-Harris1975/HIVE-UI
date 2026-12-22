import base64,json,os,selectors,subprocess,sys,tempfile,time,threading,queue,socket,socketserver,http.server,urllib.request,urllib.error
from urllib.parse import quote
CHROMIUM = "/usr/lib/chromium/chromium"
DEADLINE = time.monotonic() + 28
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


HOST="github.com"
URL="http://hive-browser-link.test/exchange"
TOKEN=os.environ.pop("HIVE_RELAY_TEST_TOKEN")
limit=262144
slots=queue.Queue()
for index in range(4):slots.put(index)
denials=set()
result="pending"
direct="pending"
transport="pending"

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*unused):return None

def check_direct():
    global direct
    try:
        with socket.create_connection((HOST,443),timeout=2):direct="unexpected-direct"
    except OSError:direct="direct-blocked"

def read_header(sock):
    message=bytearray()
    while not message.endswith(b"\r\n\r\n"):
        line=sock.recv(1)
        if not line or len(message)>=8192:raise OSError("request")
        message.extend(line)
    return message.split(b"\r\n",1)[0]

class OnlyGitHub(socketserver.BaseRequestHandler):
    def handle(self):
        global transport
        self.request.settimeout(15)
        buffer=queue.Queue(32)
        try:
            prefix=read_header(self.request)
            tokens=prefix.split(b" ")
            if len(tokens)!=3 or tokens[0]!=b"CONNECT" or tokens[1].lower()!=b"github.com:443":
                if len(tokens)==3 and tokens[1].lower()==b"example.org:443":denials.add("example")
                self.request.sendall(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
                return
            try:slot=slots.get_nowait()
            except queue.Empty:
                self.request.sendall(b"HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");return
            self.request.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            def upstream():
                total=0
                try:
                    while total<limit:
                        data=self.request.recv(8192)
                        if not data:break
                        buffer.put(data,timeout=2)
                        total+=len(data)
                except (OSError,queue.Full):pass
            threading.Thread(target=upstream,daemon=True).start()
            endpoint=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
            seq=0
            expires=time.monotonic()+18
            received=0
            while time.monotonic()<expires and result=="pending":
                try:data=buffer.get(timeout=.08)
                except queue.Empty:data=b""
                r=urllib.request.Request(URL,data=b"\x01"+data if data else b"\x00",
                    headers={"X-Hive-Relay-Token":TOKEN,"X-Hive-Relay-Seq":str(seq),"X-Hive-Relay-Slot":str(slot),"Content-Type":"application/octet-stream"},method="POST")
                with endpoint.open(r,timeout=3) as reply:
                    payload=reply.read(8193)
                    received+=len(payload)
                    if len(payload)>8192 or received>limit:transport="relay-bound";return
                    if payload:self.request.sendall(payload)
                seq+=1
            transport="relay-exchanged" if seq else "relay-no-exchange"
        except urllib.error.HTTPError as exc:transport="relay-status-"+str(exc.code)
        except (OSError,ValueError):transport="relay-client-error"

class Status(http.server.BaseHTTPRequestHandler):
    def log_message(self,*unused):pass
    def do_GET(self):
        value=(result+":"+transport+":"+direct).encode()
        self.send_response(200 if self.path=="/proof" else 404)
        self.send_header("Content-Length",str(len(value)))
        self.end_headers()
        self.wfile.write(value)
def run(home):
    read_in, write_in = os.pipe()
    read_out, write_out = os.pipe()
    flags = [
        "--headless", "--disable-dev-shm-usage", "--disable-gpu",
        "--disable-background-networking", "--no-first-run",
        "--proxy-server=http://127.0.0.1:3128","--proxy-bypass-list=<-loopback>","--disable-quic","--remote-debugging-pipe", "--allow-chrome-scheme-url", "--window-size=1024,768",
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
        blocked = invoke("Page.navigate",{"url":"https://example.org/"})
        if not blocked.get("errorText") or "example" not in denials:
            stage="unapproved-site-denial-unverified"
            raise RuntimeError("allowlist")
        stage = "github-navigation-unverified"
        d = invoke("Page.navigate",{"url":"https://github.com/login"})
        if d.get("errorText"):
            error=d["errorText"]
            stage={"net::ERR_CERT_AUTHORITY_INVALID":"github-browser-cert-unverified","net::ERR_TUNNEL_CONNECTION_FAILED":"github-browser-tunnel-unverified","net::ERR_CONNECTION_CLOSED":"github-browser-connection-closed","net::ERR_CONNECTION_RESET":"github-browser-connection-reset","net::ERR_TIMED_OUT":"github-browser-timed-out"}.get(error,"github-browser-navigation-error")
            raise RuntimeError("site unavailable")
        while time.monotonic() < DEADLINE:
            expr="location.origin==='https://github.com' && !!document.querySelector('input[name=login]') && !!document.querySelector('input[type=password]')"
            if js(expr):
                break
            time.sleep(.14)
        else:
            raise TimeoutError("login form not confirmed")
        stage="github-render-unverified"
        frame=base64.b64decode(invoke("Page.captureScreenshot",{"format":"png","captureBeyondViewport":False})["data"],validate=True)
        if len(frame)<1024 or not frame.startswith(b"\x89PNG\r\n\x1a\n"):
            raise RuntimeError("frame")
        stage="github-form-and-site-denial-verified"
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


def launch():
    global result
    if os.getuid()!=1000:
        result='unexpected-uid';return
    with tempfile.TemporaryDirectory(prefix='hive-github-check-') as h:
        result=run(h)
with socketserver.ThreadingTCPServer(("127.0.0.1",3128),OnlyGitHub) as proxy:
    threading.Thread(target=proxy.serve_forever,daemon=True).start()
    threading.Thread(target=check_direct,daemon=True).start()
    threading.Thread(target=launch,daemon=True).start()
    with http.server.HTTPServer(("0.0.0.0",3101),Status) as srv:srv.serve_forever()
