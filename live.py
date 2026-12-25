"""Local, read-only OTCFeed bridge. No broker login or orders."""
import contextlib, http.client, subprocess, collections, getpass, json, math, os, re, threading, time, urllib.error, urllib.parse, urllib.request, webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from paper_store import PaperStore

BASE = "https://otcfeed.com"
ROOT = Path(__file__).resolve().parent / "web"
HOST = "127.0.0.1"
PORT = 8765
def finite(n):
    return isinstance(n, (int,float)) and not isinstance(n,bool) and math.isfinite(n)
def candle(obj):
    if not isinstance(obj,dict): return None
    keys = ("time","open","high","low","close")
    if not all(finite(obj.get(k)) for k in keys): return None
    t,o,h,l,c = [obj[k] for k in keys]
    if t%60 or not (0<l<=min(o,c)<=max(o,c)<=h): return None
    return {k:obj[k] for k in keys}
def quote(obj):
    b=candle(obj)
    if not b or not finite(obj.get("at")): return None
    at=obj["at"]
    if not b["time"]<=at<b["time"]+60: return None
    return {**b,"at":at}
class Feed:
    def __init__(self,key):
        self.key=key; self.lock=threading.RLock(); self.gen=0; self.symbols={}; self.asset=None
        self.status="Not connected"; self.events=collections.deque(maxlen=240); self.history=[]; self.seq=0
        self.payout=None; self.catalog_error=""; self.paper=PaperStore(os.environ.get("RESULTS_DIR",str(ROOT.parent/"results")))
    @contextlib.contextmanager
    def request(self,path,params=None,timeout=12):
        # Match the successful Mac curl HTTP/1.1 test, with TLS verification ON.
        # Secret travels on the child's stdin, not the process command line.
        if not re.fullmatch(r"otcf_[A-Za-z0-9_-]+",self.key):
            raise ValueError("API key format incorrect")
        url=BASE+path+("?" + urllib.parse.urlencode(params) if params else "")
        streaming=path=="/v1/stream"
        args=["curl","-q","--http1.1","--silent","--show-error","--no-buffer","--include","--suppress-connect-headers","--connect-timeout",str(timeout),"--max-time","615" if streaming else "20","--config","-",url]
        if streaming:args[1:1]=[];args.extend(["--speed-limit","1","--speed-time","15"])
        p=subprocess.Popen(args,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
        try:
            p.stdin.write(('header = "Authorization: Bearer '+self.key+'"\n').encode("ascii"));p.stdin.close()
            while True:
                line=p.stdout.readline(4096)
                m=re.match(rb"HTTP/1\.[01] (\d{3})(?: |\r?$)",line)
                if not m:
                    raise ConnectionError("curl: no HTTP response")
                code=int(m.group(1));headers=http.client.parse_headers(p.stdout)
                if code>=200:break
            if code!=200:
                # Only expose a machine-readable provider error code, never raw headers/key.
                try:
                    raw=p.stdout.read(4096);obj=json.loads(raw)
                    hint=obj.get("code","")
                    if hint not in {"invalid_request","invalid_api_key","authentication_required","plan_required","history_not_in_plan","invalid_parameter","rate_limited","daily_quota_exceeded","too_many_streams","server_error","unavailable"}:hint=""
                except Exception:hint=""
                raise urllib.error.HTTPError(url,code,hint,headers,None)
            yield p.stdout
            if p.poll() not in (None,0):raise ConnectionError("curl stream interrupted")
        finally:
            if p.poll() is None:
                p.terminate()
                try:p.wait(timeout=2)
                except subprocess.TimeoutExpired:p.kill();p.wait()
            p.stdout.close()
    def get(self,path,params=None):
        with self.request(path,params) as r: return json.load(r)
    def load(self):
        try:
            r=self.get("/v1/symbols")
            if not r.get("ok"): raise RuntimeError("Catalogue unavailable")
            self.symbols={s["symbol"]:{"id":s["symbol"],"name":s.get("name",s["symbol"]),"status":s.get("status","UNKNOWN")} for s in r["symbols"] if isinstance(s.get("symbol"),str) and s["symbol"].startswith("po.") and "_otc" in s["symbol"].lower()}
            if not self.symbols: raise RuntimeError("No Pocket Option OTC symbols")
            self.catalog_error=""
        except Exception as e: self.catalog_error=error(e)
    def start(self,asset):
        if asset not in self.symbols: raise ValueError("Choose a Pocket Option OTC symbol.")
        with self.lock:
            self.paper.interrupt("Asset changed"); self.gen+=1; g=self.gen; self.asset=asset; self.status="Connecting to OTCFeed…"; self.events.clear(); self.history=[]; self.payout=None
        threading.Thread(target=self.stream,args=(g,asset),daemon=True).start()
    def stop(self):
        with self.lock:
            self.paper.interrupt("Stopped or disconnected"); self.gen+=1; self.asset=None; self.events.clear(); self.history=[]; self.payout=None; self.status="Stopped"
    def active(self,g):
        with self.lock: return self.gen==g and self.asset is not None
    def stream(self,g,asset):
        try:
            raw=self.get("/v1/candles",{"symbol":asset,"tf":"1m","limit":150})
            hist=[candle(b) for b in raw.get("candles",[]) if b.get("complete") is True]
            with self.lock:
                if self.gen!=g:return
                self.history=sorted([b for b in hist if b],key=lambda x:x["time"])
        except Exception as e:
            with self.lock:
                if self.gen!=g:return
                self.status="History unavailable: "+error(e)
        failures=0
        while self.active(g):
            retry_after=0
            try:
                got=False
                with self.request("/v1/stream",{"symbol":asset},timeout=12) as r:
                    for line in r:
                        if not self.active(g): return
                        if not line.startswith(b"data:"): continue
                        try: obj=json.loads(line[5:].strip()); b=quote(obj)
                        except (ValueError,TypeError): continue
                        if not b: continue
                        with self.lock:
                            if self.gen!=g:return
                            if self.events and b["at"]<=self.events[-1]["at"]:continue
                            self.seq+=1; b["seq"]=self.seq; b["received_at"]=time.time(); self.events.append(b)
                            p=obj.get("payout"); self.payout=p if isinstance(p,dict) else None
                            if self.payout and self.payout.get("active") is False:self.paper.interrupt("Market inactive")
                            self.paper.observe(asset,b)
                            if hasattr(self,"on_quote"):self.on_quote(asset,b)
                            self.status="Live event received"; got=True; failures=0
                            minute=b["time"]
                            if getattr(self,"refresh_marker",None)!=(g,minute):
                                self.refresh_marker=(g,minute)
                                threading.Thread(target=self.refresh,args=(g,asset),daemon=True).start()
                if not got: failures+=1
            except urllib.error.HTTPError as e:
                with self.lock:
                    if self.gen!=g:return
                    self.status=error(e)
                if e.code in (400,401,403,404,422):return
                try:retry_after=max(0,float(e.headers.get("Retry-After",0)))
                except (TypeError,ValueError):retry_after=0
                if retry_after>300:
                    with self.lock:
                        if self.gen==g:self.status="Rate limit · reconnect after server interval."
                    return
                failures+=1
            except Exception as e:
                with self.lock:
                    if self.gen!=g:return
                    self.status="Disconnected · reconnecting"
                failures+=1
            if failures>=5:
                with self.lock:
                    if self.gen==g:self.status="Reconnect failed. Stop and reconnect."
                return
            # Interruptible delay, including normal 10-min reconnect.
            for _ in range(max(5,int(retry_after*10+1),min(300,10*2**failures))):
                if not self.active(g):return
                time.sleep(.1)
    def refresh(self,g,asset):
        try:
            # The previous minute may take a moment to become complete.
            time.sleep(2)
            if not self.active(g):return
            raw=self.get("/v1/candles",{"symbol":asset,"tf":"1m","limit":150})
            hist=[candle(b) for b in raw.get("candles",[]) if b.get("complete") is True]
            with self.lock:
                if self.gen==g:self.history=sorted([b for b in hist if b],key=lambda x:x["time"])
        except Exception:pass
    def register_signal(self,d):
        with self.lock:
            if self.payout and self.payout.get("active") is False:return False,"Market inactive"
            return self.paper.register(d,self.asset,self.events,self.gen)
    def watchdog(self):
        while True:
            time.sleep(.25)
            with self.lock:self.paper.expire()
    def snapshot(self):
        with self.lock:
            return {"generation":self.gen,"asset":self.asset,"status":self.status,"events":list(self.events),"history":list(self.history),"payout":self.payout,"outcomes":self.paper.snapshot()}
def error(e):
    if isinstance(e,urllib.error.HTTPError):
        return {401:"401: Invalid API key",403:"403: Live plan not authorized",429:"429: API limit reached",503:"503: Feed temporarily unavailable"}.get(e.code,"HTTP "+str(e.code)) + ((" · "+str(e.reason)) if e.reason else "")
    if isinstance(e,ValueError) and str(e)=="API key format incorrect":return "API key format incorrect · copy from OTCFeed dashboard"
    if isinstance(e,FileNotFoundError):return "curl not installed"
    if isinstance(e,RuntimeError):return str(e)
    if isinstance(e,ConnectionError):return "HTTP/1.1 connection unavailable"
    return "Connection or data unavailable"
class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def authorized(self): return self.headers.get("Host")==f"{HOST}:{PORT}"
    def reply(self,code,body,typ="application/json"):
        data=json.dumps(body,allow_nan=False).encode() if isinstance(body,dict) else body
        self.send_response(code);self.send_header("Content-Type",typ);self.send_header("Cache-Control","no-store");self.send_header("X-Content-Type-Options","nosniff");self.send_header("Content-Length",str(len(data)));self.end_headers()
        try:self.wfile.write(data)
        except (BrokenPipeError,ConnectionResetError):pass
    def do_GET(self):
        if not self.authorized():return self.reply(403,{"error":"Forbidden"})
        if self.path=="/api/symbols":return self.reply(200,{"symbols":list(self.server.feed.symbols.values()),"error":self.server.feed.catalog_error})
        if self.path=="/api/state":return self.reply(200,self.server.feed.snapshot())
        if self.path in ("/api/results.csv","/api/quotes.csv"):
            with self.server.feed.lock:
                data=self.server.feed.paper.results_csv() if self.path=="/api/results.csv" else self.server.feed.paper.raw_csv()
            return self.reply(200,data,"text/csv; charset=utf-8")
        name="panel.html" if self.path=="/" else self.path.lstrip("/")
        if not re.fullmatch(r"[a-zA-Z0-9_.-]+",name):return self.reply(404,{"error":"Not found"})
        p=ROOT/name
        if not p.is_file():return self.reply(404,{"error":"Not found"})
        typ={".html":"text/html; charset=utf-8",".js":"text/javascript; charset=utf-8",".css":"text/css"}.get(p.suffix,"application/octet-stream")
        self.reply(200,p.read_bytes(),typ)
    def do_POST(self):
        if not self.authorized() or self.headers.get("Origin")!=f"http://{HOST}:{PORT}" or self.headers.get("Content-Type")!="application/json":return self.reply(403,{"error":"Forbidden"})
        try:
            n=int(self.headers.get("Content-Length",0))
            if not 0<n<=2048:raise ValueError("Invalid request")
            d=json.loads(self.rfile.read(n))
            if self.path=="/api/start":self.server.feed.start(d["asset"])
            elif self.path=="/api/stop":self.server.feed.stop()
            elif self.path=="/api/signal":
                ok,msg=self.server.feed.register_signal(d)
                return self.reply(200 if ok else 409,{"ok":ok,"error":msg,"outcomes":self.server.feed.snapshot()["outcomes"]})
            else:return self.reply(404,{"error":"Not found"})
            return self.reply(200,{"ok":True})
        except (KeyError,ValueError,TypeError):return self.reply(400,{"error":"Invalid asset or request"})
def main():
    key=os.environ.get("OTCFEED_API_KEY") or getpass.getpass("Paste your OTCFeed API key (hidden), then Enter: ").strip()
    if not key: print("No key entered.");return
    feed=Feed(key);print("Checking Pocket Option OTC catalogue via curl HTTP/1.1…");feed.load()
    if feed.catalog_error:print(feed.catalog_error)
    print("Pocket Option OTC assets:",len(feed.symbols))
    if not feed.symbols:
        print("Catalogue not loaded. No scanner started; see error above.")
        return
    server=ThreadingHTTPServer((HOST,PORT),Handler);server.feed=feed
    threading.Thread(target=feed.watchdog,daemon=True).start()
    url=f"http://{HOST}:{PORT}";print("Open",url,"· keep this window open. Ctrl+C stops it.");webbrowser.open(url)
    try:server.serve_forever()
    except KeyboardInterrupt:pass
    finally:feed.stop();server.server_close()
if __name__=="__main__":main()
