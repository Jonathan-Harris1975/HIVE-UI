"""Private egress worker: forward opaque TLS only to public IPv4 HTTPS peers."""
import hmac
import http.server
import ipaddress
import os
import re
import select
import socket
import threading
import time

KEY = os.environ.pop("HIVE_DIALER_TOKEN")
MAX_CHANNELS = 24
MAX_STREAMS = 96
MAX_STREAM_BYTES = 8388608
MAX_BYTES = 50331648
FRAME = 8192
EXPIRY = time.monotonic()+295
REJECT_SUFFIXES = frozenset(("arpa","test","localhost","local","internal","localdomain","invalid","example","onion","lan","corp","home"))
NAME = re.compile(r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})\Z")
CONN = re.compile(r"[a-f0-9]{32}\Z")
lock=threading.Lock()
channels={}
closed=set()
total=0

def valid(host):
    return NAME.fullmatch(host) and host.rsplit(".",1)[-1] not in REJECT_SUFFIXES

def safe(a):
    x=ipaddress.IPv4Address(a)
    return x.is_global and not (x.is_multicast or x.is_reserved or x.is_loopback or x.is_link_local or x.is_unspecified)

def dial(host):
    if not valid(host): raise ValueError("address")
    entries=socket.getaddrinfo(host,443,socket.AF_INET,socket.SOCK_STREAM,socket.IPPROTO_TCP)
    peers=sorted({row[4][0] for row in entries})
    # Fail on mixed public/private answers; never re-resolve the hostname while dialing.
    if not peers or len(peers)>32 or any(not safe(a) for a in peers):raise ValueError("address")
    for addr in peers[:4]:
        sock=socket.socket(socket.AF_INET,socket.SOCK_STREAM)
        try:
            sock.settimeout(2.0)
            sock.connect((addr,443))
            sock.settimeout(.7)
            return sock
        except OSError:
            sock.close()
    raise OSError("connect")

def reserve(data):
    global total
    with lock:
        if total+data>MAX_BYTES:return False
        total+=data
        return True

class Peer:
    def __init__(self, host):
        self.host=host
        self.socket=None
        self.seq=0
        self.bytes=0
        self.lock=threading.Lock()

def find(ident,host,create):
    with lock:
        if ident in closed:return None
        peer=channels.get(ident)
        if peer or not create:return peer
        if len(channels)>=MAX_CHANNELS or len(channels)+len(closed)>=MAX_STREAMS:return None
        peer=Peer(host)
        channels[ident]=peer
        return peer

def forget(ident):
    with lock:
        peer=channels.pop(ident,None)
        if peer:closed.add(ident)
    if peer and peer.socket:
        try:peer.socket.shutdown(socket.SHUT_RDWR)
        except OSError:pass
        peer.socket.close()

class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version="HTTP/1.0"
    def setup(self):
        super().setup()
        self.connection.settimeout(4)
    def log_message(self,*unused):return
    def reply(self,code,body=b""):
        self.send_response(code)
        self.send_header("Content-Type","application/octet-stream")
        self.send_header("Cache-Control","no-store")
        self.send_header("Content-Length",str(len(body)))
        self.end_headers()
        if body:self.wfile.write(body)
    def do_GET(self):
        self.reply(204 if self.path=="/ready" else 404)
    def do_POST(self):
        if self.path not in ("/exchange","/close") or time.monotonic()>EXPIRY or not hmac.compare_digest(self.headers.get("X-Dialer-Key",""),KEY):
            self.reply(404);return
        ident=self.headers.get("X-Relay-Connection","")
        host=self.headers.get("X-Relay-Host","")
        key_seq=self.headers.get("X-Relay-Sequence","")
        if not CONN.fullmatch(ident) or not valid(host) or not re.fullmatch(r"[0-9]{1,5}",key_seq):
            self.reply(400);return
        number=int(key_seq)
        if self.path=="/close":
            peer=find(ident,host,False)
            if peer and peer.host==host:forget(ident)
            self.reply(204);return
        raw=self.headers.get("Content-Length","")
        if not re.fullmatch(r"[1-9][0-9]{0,3}",raw) or int(raw)>FRAME+1:
            self.reply(400);return
        data=self.rfile.read(int(raw))
        if len(data)!=int(raw) or (data[0]!=0 and data[0]!=1) or (data[0]==0 and len(data)!=1):
            self.reply(400);return
        peer=find(ident,host,number==0)
        if not peer or peer.host!=host or not peer.lock.acquire(False):
            self.reply(409);return
        try:
            if number!=peer.seq:
                self.reply(409);return
            if not peer.socket:peer.socket=dial(host)
            peer.bytes+=len(data)-1
            if peer.bytes>MAX_STREAM_BYTES or not reserve(len(data)-1):
                forget(ident);self.reply(413);return
            if len(data)>1:peer.socket.sendall(data[1:])
            chunk=b""
            if select.select([peer.socket],[],[],.10)[0]:
                chunk=peer.socket.recv(FRAME)
                if not chunk:
                    forget(ident);self.reply(204);return
            peer.bytes+=len(chunk)
            if peer.bytes>MAX_STREAM_BYTES or not reserve(len(chunk)):
                forget(ident);self.reply(413);return
            peer.seq+=1
            self.reply(200,chunk)
        except ValueError:
            forget(ident);self.reply(403)
        except OSError:
            forget(ident)
            try:self.reply(502)
            except OSError:pass
        finally:peer.lock.release()

class QuietServer(http.server.ThreadingHTTPServer):
    def handle_error(self,*unused):return

if __name__=="__main__":
    if os.getuid()!=1000 or len(KEY)!=48:raise SystemExit(2)
    with QuietServer(("0.0.0.0",3129),Handler) as api:api.serve_forever()
