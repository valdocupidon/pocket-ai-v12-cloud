"""Single shared snapshot producer, authenticated origin-bound WebSocket, bounded clients."""
import base64, hashlib, hmac, json, secrets, select, socket, threading, time
from websockets.protocol import Protocol, SERVER, OPEN
from websockets.frames import Frame, Opcode
GUID='258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
class StateHub:
    def __init__(self,feed):
        self.feed=feed;self.event=threading.Event();self.lock=threading.Lock();self.clients=threading.BoundedSemaphore(12)
        self.latest=None;self.seq=0;self.secret=secrets.token_bytes(32)
        self.stop=threading.Event()
        self.thread=threading.Thread(target=self.run,daemon=True);self.thread.start()
    def ticket(self):
        data=str(int(time.time())+60)+'.'+secrets.token_hex(12)
        return 'otc.'+data+'.'+hmac.new(self.secret,data.encode(),hashlib.sha256).hexdigest()
    def validate(self,ticket):
        try:
            prefix,expiry,nonce,tag=ticket.split('.')
            exp=int(expiry)
            return prefix=='otc' and time.time()<=exp<=time.time()+61 and len(nonce)==24 and hmac.compare_digest(tag,hmac.new(self.secret,(expiry+'.'+nonce).encode(),hashlib.sha256).hexdigest())
        except (ValueError,TypeError):return False
    def notify(self):self.event.set()
    def run(self):
        while not self.stop.is_set():
            self.event.wait(.5);self.event.clear()
            try:
                state=self.feed.snapshot()
                payload=json.dumps({'type':'state','state':state},allow_nan=False,separators=(',',':')).encode()
                with self.lock:self.seq+=1;self.latest=payload
            except Exception:pass
    def get(self):
        with self.lock:return self.seq,self.latest
    def serve(self,h):
        # Short-lived token is issued only via authenticated same-origin HTTP.
        # Exact Origin blocks cross-site websocket abuse; no credential in URL.
        if h.headers.get('Origin')!=h.server.origin:return h.reply(403,{'error':'Forbidden origin'})
        protocols=[x.strip() for x in h.headers.get('Sec-WebSocket-Protocol','').split(',')]
        ticket=next((x for x in protocols if self.validate(x)),None)
        if not ticket:return h.reply(403,{'error':'Invalid or expired ticket'})
        key=h.headers.get('Sec-WebSocket-Key','')
        try:
            if len(base64.b64decode(key,validate=True))!=16:raise ValueError()
            if h.headers.get('Upgrade','').lower()!='websocket' or 'upgrade' not in [x.strip().lower() for x in h.headers.get('Connection','').split(',')] or h.headers.get('Sec-WebSocket-Version')!='13':raise ValueError()
        except ValueError:return h.reply(400,{'error':'Invalid websocket request'})
        if not self.clients.acquire(blocking=False):return h.reply(503,{'error':'Too many dashboard connections'})
        try:
            h.send_response(101);h.send_header('Upgrade','websocket');h.send_header('Connection','Upgrade')
            h.send_header('Sec-WebSocket-Accept',base64.b64encode(hashlib.sha1((key+GUID).encode()).digest()).decode())
            h.send_header('Sec-WebSocket-Protocol',ticket);h.end_headers();h.wfile.flush()
            h.close_connection=True;conn=h.connection;conn.settimeout(2)
            proto=Protocol(SERVER,state=OPEN,max_size=2048);last_seq=0;last_ping=0;last_input=time.monotonic()
            self.notify()
            def flush():
                for data in proto.data_to_send():
                    if data:conn.sendall(data)
            while not self.stop.is_set() and proto.state==OPEN:
                seq,payload=self.get()
                if seq!=last_seq and payload:
                    proto.send_text(payload);flush();last_seq=seq
                now=time.monotonic()
                if now-last_input>35:break
                if now-last_ping>15:proto.send_ping(b'cloud');flush();last_ping=now
                if not select.select([conn],[],[],.04)[0]:continue
                buf=conn.recv(8192)
                if not buf:break
                proto.receive_data(buf);recv=time.time();last_input=time.monotonic()
                for event in proto.events_received():
                    if not isinstance(event,Frame) or event.opcode!=Opcode.TEXT or not event.fin:continue
                    try:
                        m=json.loads(bytes(event.data));nonce=m.get('nonce')
                        if m.get('type')=='clock' and isinstance(nonce,str) and len(nonce)<=80:
                            proto.send_text(json.dumps({'type':'clock','nonce':nonce,'recv':recv,'sent':time.time()},separators=(',',':')).encode())
                    except (ValueError,TypeError,AttributeError):pass
                flush()
            if proto.state==OPEN:
                proto.send_close(1001,'Reconnect');flush()
        except (OSError,ValueError,RuntimeError):pass
        finally:self.clients.release()
