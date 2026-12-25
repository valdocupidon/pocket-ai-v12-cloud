"""Six paper-only variants per signal; no interpolated prices or broker settlement."""
import csv, json, time, uuid
from pathlib import Path
from paper_store import csv_bytes, MAX_LATE, ARRIVAL_GRACE
FIELDS='signal_id asset direction strategies timeframe_sec expiry_sec delay_sec signal_at entry_target entry_at entry_price target_at exit_at exit_price result reason'.split()
class Comparison:
    def __init__(self,folder):
        self.path=Path(folder)/'comparison.json';self.pending=[];self.rows=[];self.warning=''
        if self.path.exists():
            try:
                d=json.loads(self.path.read_text());self.rows=d['rows'];self.pending=d['pending']
                self.interrupt('Server restarted')
            except Exception:
                self.warning='Comparison journal unreadable';self.rows=[];self.pending=[];self.path=self.path.with_name('comparison_'+uuid.uuid4().hex+'.json')
    def save(self):
        try:
            p=self.path.with_suffix('.tmp');p.write_text(json.dumps({'rows':self.rows,'pending':self.pending}));p.replace(self.path)
        except OSError:self.warning='Comparison save failed; export CSV'
    def register(self,p,b):
        uid=uuid.uuid4().hex
        for delay in (0,1,2):
            for exp in (5,10):
                r={k:p[k] for k in ('asset','direction','strategies','timeframe_sec')}
                r.update(signal_id=uid,expiry_sec=exp,delay_sec=delay,signal_at=p['signal_registered_at'],entry_target=b['at'] if delay==0 else p['signal_registered_at']+delay)
                if delay==0:r.update(entry_at=b['at'],entry_price=b['close'],target_at=b['at']+exp)
                self.pending.append(r)
        self.save()
    def finish(self,r,result,reason,b=None):
        r.update(result=result,reason=reason,exit_at=b['at'] if b else None,exit_price=b['close'] if b else None)
        self.rows.append(r);self.pending.remove(r);self.save()
    def interrupt(self,reason):
        for r in self.pending[:]:self.finish(r,'VOID',reason)
    def expire(self,now):
        for r in self.pending[:]:
            if now>r.get('target_at',r['entry_target'])+MAX_LATE+ARRIVAL_GRACE:self.finish(r,'VOID','No timely quote')
    def observe(self,asset,b):
        self.expire(b['received_at'])
        for r in self.pending[:]:
            if r['asset']!=asset:continue
            if 'entry_at' not in r:
                if b['at']<r['entry_target']:continue
                if b['at']-r['entry_target']>MAX_LATE:self.finish(r,'VOID','Late entry quote');continue
                r.update(entry_at=b['at'],entry_price=b['close'],target_at=b['at']+r['expiry_sec']);self.save();continue
            if b['at']<r['target_at']:continue
            if b['at']-r['target_at']>MAX_LATE:self.finish(r,'VOID','Late exit quote');continue
            d=(b['close']>r['entry_price'])-(b['close']<r['entry_price'])
            self.finish(r,'TIE' if not d else 'WIN' if d==(1 if r['direction']=='BUY' else -1) else 'LOSS','Observed API endpoints',b)
    def snapshot(self):
        groups=[]
        for delay in (0,1,2):
            for expiry in (5,10):
                c={k:0 for k in ('WIN','LOSS','TIE','VOID')}
                for r in self.rows:
                    if r['delay_sec']==delay and r['expiry_sec']==expiry:c[r['result']]+=1
                groups.append(dict(delay=delay,expiry=expiry,**c))
        return {'groups':groups,'pending':len(self.pending),'warning':self.warning}
    def export(self):return csv_bytes(FIELDS,self.rows)
