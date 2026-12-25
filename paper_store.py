"""Backend-only paper results and timestamped observed quotes. No broker trades."""
import csv, io, json, math, time, uuid
from pathlib import Path

MAX_LATE=1.25
ARRIVAL_GRACE=3.0
MAX_ROWS=100000
RESULT_FIELDS="session asset direction timeframe_sec expiry_sec signal_registered_at entry_at entry_received_at entry_price target_at exit_at exit_received_at exit_price late_seconds exit_feed_age_seconds samples max_gap_seconds missing_second_buckets result evidence strategies signal_reason reason".split()
QUOTE_FIELDS="session asset seq at received_at feed_age_seconds time open high low close".split()
def csv_bytes(fields,rows):
    s=io.StringIO(newline="")
    w=csv.DictWriter(s,fieldnames=fields,extrasaction="ignore")
    w.writeheader()
    for r in rows:w.writerow({k:("'"+v if isinstance(v,str) and v[:1] in ("=","+","-","@","\t","\r") else v) for k,v in r.items()})
    return s.getvalue().encode("utf-8")

class PaperStore:
    # Feed owns an RLock; callers serialize every operation.
    def __init__(self,folder):
        self.folder=Path(folder); self.folder.mkdir(parents=True,exist_ok=True)
        self.session=uuid.uuid4().hex; self.path=self.folder/"outcomes.json"
        self.raw_path=self.folder/("quotes_"+self.session+".csv")
        self.records=[];self.pending=None; self.warning="";self.raw_count=0;self.last_at=None
        try:
            if self.path.exists():
                saved=json.loads(self.path.read_text())
                self.records=saved["records"];self.pending=saved.get("pending")
        except Exception:
            self.warning="Old results unreadable; new journal created."
            self.path=self.folder/("outcomes_"+self.session+".json")
        self.raw_path.write_bytes(csv_bytes(QUOTE_FIELDS,[]))
        if self.pending:self.finish("VOID","Server restarted before settlement")
    def persist(self):
        try:
            p=self.path.with_suffix(".tmp")
            p.write_text(json.dumps({"records":self.records,"pending":self.pending},allow_nan=False));p.replace(self.path)
        except Exception:self.warning="Results could not be saved; export CSV now."
    def finish(self,result,reason,b=None):
        if not self.pending:return
        p=self.pending
        self.records.append({**p,"result":result,"reason":reason,"exit_at":b["at"] if b else None,"exit_received_at":b["received_at"] if b else None,"exit_price":b["close"] if b else None,"late_seconds":max(0,b["at"]-p["target_at"]) if b else None,"exit_feed_age_seconds":b["received_at"]-b["at"] if b else None})
        self.pending=None;self.persist()
    def interrupt(self,reason):self.finish("VOID",reason)
    def expire(self,now=None):
        now=time.time() if now is None else now
        if self.pending and now>self.pending["target_at"]+MAX_LATE+ARRIVAL_GRACE:
            self.finish("VOID","No usable expiry quote before deadline")
    def settle(self,b):
        p=self.pending
        if not p or b["at"]<=p["last_at"]:return
        gap=b["at"]-p["last_at"]
        p["samples"]+=1;p["max_gap_seconds"]=max(p["max_gap_seconds"],gap)
        p["missing_second_buckets"]+=max(0,math.floor(b["at"])-math.floor(p["last_at"])-1)
        p["last_at"]=b["at"]
        if b["at"]<p["target_at"]:return
        if b["at"]-p["target_at"]>MAX_LATE:
            self.finish("VOID","First available expiry quote too late");return
        if b["received_at"]>p["target_at"]+MAX_LATE+ARRIVAL_GRACE:
            self.finish("VOID","Expiry quote arrived after collection deadline");return
        d=(b["close"]>p["entry_price"])-(b["close"]<p["entry_price"])
        result="TIE" if not d else "WIN" if d==(1 if p["direction"]=="BUY" else -1) else "LOSS"
        self.finish(result,"Observed API endpoint; intermediate gaps recorded",b)
    def observe(self,asset,b):
        self.expire(b["received_at"])
        if self.raw_count<MAX_ROWS:
            try:
                row={"session":self.session,"asset":asset,**b,"feed_age_seconds":b["received_at"]-b["at"]}
                with self.raw_path.open("ab") as f:f.write(csv_bytes(QUOTE_FIELDS,[row]).split(b"\r\n",1)[1])
                self.raw_count+=1
            except OSError:self.warning="Raw quote recording failed."
        elif not self.warning:self.warning="Quote recorder reached 100,000 rows; export and restart."
        if self.pending and self.pending["asset"]==asset:self.settle(b)
    def register(self,d,asset,events,generation,now=None):
        now=time.time() if now is None else now
        self.expire(now)
        if self.pending:return False,"A previous signal is still pending"
        if not asset or d.get("generation")!=generation:return False,"Asset changed"
        if d.get("direction") not in ("BUY","SELL") or d.get("tf") not in (5,10,60) or d.get("expiry") not in (5,10):return False,"Invalid signal settings"
        items=list(events);b=next((x for x in items if x["seq"]==d.get("seq")),None)
        if not b or not -.5<=now-b["at"]<=2.5:return False,"Entry quote unavailable or stale"
        if any(x.get("session")==self.session and x.get("entry_seq")==b["seq"] for x in self.records):return False,"Signal already recorded"
        def safe(name,n):return str(d.get(name,""))[:n]
        self.pending={"session":self.session,"asset":asset,"entry_seq":b["seq"],"direction":d["direction"],"timeframe_sec":d["tf"],"expiry_sec":d["expiry"],"signal_registered_at":now,"entry_at":b["at"],"entry_received_at":b["received_at"],"entry_price":b["close"],"target_at":b["at"]+d["expiry"],"samples":1,"max_gap_seconds":0.0,"missing_second_buckets":0,"last_at":b["at"],"evidence":safe("evidence",30),"strategies":safe("strategies",1000),"signal_reason":safe("reason",500)}
        self.persist()
        # The stream can already have delivered events while the UI registers.
        for x in items:
            if x["seq"]>b["seq"]:self.settle(x)
        return True,"Recorded by server"
    def snapshot(self):
        self.expire()
        counts={k:0 for k in ("WIN","LOSS","TIE","VOID")}
        for r in self.records:
            if r.get("result") in counts:counts[r["result"]]+=1
        n=counts["WIN"]+counts["LOSS"]
        return {"counts":counts,"rate":100*counts["WIN"]/n if n else None,"pending":self.pending,"recent":self.records[-5:][::-1],"total":len(self.records),"warning":self.warning,"raw_count":self.raw_count}
    def results_csv(self):return csv_bytes(RESULT_FIELDS,self.records)
    def raw_csv(self):return self.raw_path.read_bytes()
