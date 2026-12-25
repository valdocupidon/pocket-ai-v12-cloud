"""Private, shared OTCFeed research dashboard. One active market; no orders."""
import os, time, json, base64, hmac, subprocess, threading, select
from http.server import ThreadingHTTPServer
from pathlib import Path
from live import Feed, Handler, ROOT
from comparison import Comparison
from cloud_socket import StateHub
class Engine:
    def __init__(self):
        self.proc=subprocess.Popen(['node',str(ROOT.parent/'engine.cjs')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,bufsize=1)
    def call(self,op,**data):
        self.proc.stdin.write(json.dumps(dict(op=op,now=time.time(),**data),allow_nan=False)+'\n');self.proc.stdin.flush()
        if not select.select([self.proc.stdout],[],[],2)[0]:raise RuntimeError('Engine timeout')
        payload=json.loads(self.proc.stdout.readline())
        if payload.get('error')=='Scanner engine error':raise RuntimeError('Engine error')
        return payload
class CloudFeed(Feed):
    def __init__(self,key):
        super().__init__(key)
        self.comparison=Comparison(self.paper.folder);self.engine=Engine();self.tf=60;self.expiry=5;self.auto_enabled=False;self.view={};self.last_signal=None;self.last_output=None;self.hist_marker=None;self.engine_error=''
    def start(self,asset):
        with self.lock:
            if asset not in self.symbols:raise ValueError('Unknown asset')
            self.comparison.interrupt('Asset changed');self.engine.call('reset');self.view={};self.last_signal=None;self.last_output=None;self.hist_marker=None;self.auto_enabled=False
            super().start(asset)
    def stop(self):
        with self.lock:
            self.comparison.interrupt('Stopped'); self.auto_enabled=False;self.engine.call('reset');self.view={};self.last_signal=None;self.last_output=None;super().stop()
    def configure(self,d,scan=False):
        with self.lock:
            tf=d.get('tf');exp=d.get('expiry')
            if tf not in (5,10,60) or exp not in (5,10):return {'ok':False,'error':'Invalid settings'}
            if scan and (self.paper.pending or self.comparison.pending):return {'ok':False,'error':'Tann tout fenèt rechèch yo fini.'}
            if self.view.get('auto',{}).get('signal',{}).get('active') and (tf!=self.tf or exp!=self.expiry):return {'ok':False,'error':'Scan active'}
            if scan and not self.fresh():return {'ok':False,'error':'Tann pri API fre.'}
            self.tf=tf;self.expiry=exp
            if scan:return self.engine.call('scan',tf=tf,expiry=exp)
            self.auto_enabled=d.get('enabled') is True
            return {'ok':True}
    def fresh(self):
        return bool(self.asset and self.events and -.5<=time.time()-self.events[-1]['at']<=1.5 and (self.payout or {}).get('active') is not False)
    def on_quote(self,asset,b):
        try:
            if (self.payout or {}).get('active') is False:
                self.comparison.interrupt('Market inactive');self.engine.call('stop',reason='Market inactive');return
            self.comparison.observe(asset,b)
            if self.hist_marker is not self.history:
                self.engine.call('history',history=self.history);self.hist_marker=self.history
            self.view=self.engine.call('quote',quote=b)
            v=self.view['auto']['signal']
            marker=(self.gen,v.get('entryTime'))
            if v['status'] in ('BUY','SELL') and marker!=self.last_signal and v.get('entryTime')==int(b['at']) and v.get('entry')==b['close']:
                self.last_signal=marker
                d=dict(generation=self.gen,seq=b['seq'],direction=v['status'],tf=v['tf'],expiry=v['expiry'],evidence=v.get('evidence'),strategies=' + '.join(m['name'] for m in v.get('matches',[])),reason=v.get('reason'))
                if not self.comparison.pending and v.get('evidence')=='rules':
                    ok,msg=self.register_signal(d)
                    if ok:
                        self.comparison.register(self.paper.pending,b)
                        self.last_output={'id':self.paper.session+'-'+str(self.gen)+'-'+str(b['seq']),'at':b['at'],'published_at':time.time(),'direction':v['status'],'asset':asset}
                    else:self.engine_error=msg
            self.engine_error=''
            if self.auto_enabled and not self.paper.pending and not self.comparison.pending and self.fresh() and not v.get('active') and self.view.get('run',0)>=3:
                self.engine.call('scan',tf=self.tf,expiry=self.expiry)
        except Exception:
            self.engine_error='Scanner engine unavailable · restart service';self.auto_enabled=False
        finally:
            if hasattr(self,'hub'):self.hub.notify()
    def watchdog(self):
        while True:
            time.sleep(.25)
            with self.lock:
                now=time.time();self.paper.expire(now);self.comparison.expire(now)
                if self.asset and not self.fresh() and self.view.get('run',0):
                    try:self.engine.call('stop',reason='API price stale or market inactive');self.view=self.engine.call('state',tf=self.tf)
                    except Exception:self.engine_error='Scanner engine unavailable'
    def strategy_research(self):
        # Prespecified shadow group; candidates do not change rules or registration.
        # Show at the same observation horizon and zero added delay for every group.
        groups={n:{'WIN':0,'LOSS':0,'VOID':0,'TIE':0} for n in ('Momentum / Rejection','Breakout only','Other')}
        for row in self.comparison.rows:
            if row['delay_sec']!=0 or row['expiry_sec']!=5:continue
            names=[x.split(' · ')[0] for x in row['strategies'].split(' + ')]
            group='Momentum / Rejection' if any(n in ('Dynamic Momentum','Trend Momentum','Dynamic Rejection') for n in names) else 'Breakout only' if names and set(names)=={'Dynamic Breakout'} else 'Other'
            groups[group][row['result']]+=1
        return groups
    def snapshot(self):
        with self.lock:
            try:self.view=self.engine.call('state',tf=self.tf)
            except Exception:self.engine_error='Scanner engine unavailable'
            v=self.view.get('auto',{}).get('signal',{})
            fresh=self.fresh()
            # Only publish successfully registered rule-confirmed signals, never stale ones.
            out=self.last_output
            if v.get('status') in ('BUY','SELL'):
                if not out or v.get('entryTime')!=int(out['at']) or not fresh or time.time()-out['at']>3:
                    v.update(status='STALE',reason='Signal no longer fresh or not recorded')
                else:v.update(entryTime=out['at'],age=max(0,time.time()-out['at']))
            last=self.events[-1] if self.events else {}
            note=self.status
            if last:note+=' · Price age: '+str(round(max(0,time.time()-last['at']),2))+'s'
            return dict(connected=bool(self.symbols),monitoring=bool(self.asset),asset=self.symbols.get(self.asset,{}).get('name',self.asset),assetId=self.asset,quote=last.get('close') if fresh else None,quoteStatus=self.status,fresh=fresh,run=self.view.get('run',0),note=self.engine_error or self.catalog_error or note,auto=self.view.get('auto',{}),chartHistory=self.view.get('chartHistory'),outcomes=self.paper.snapshot(),comparison=self.comparison.snapshot(),strategy_research=self.strategy_research(),settings={'tf':self.tf,'expiry':self.expiry,'enabled':self.auto_enabled},output=out,server_now=time.time())
class CloudHandler(Handler):
    protocol_version='HTTP/1.1'
    def authorized(self):
        expected='Basic '+base64.b64encode(('valdo:'+self.server.password).encode()).decode()
        supplied=self.headers.get('Authorization','')
        return hmac.compare_digest(supplied.encode(),expected.encode())
    def challenge(self):
        self.send_response(401);self.send_header('WWW-Authenticate','Basic realm="Pocket AI Cloud"');self.send_header('Cache-Control','no-store');self.send_header('Content-Length','0');self.end_headers()
    def do_GET(self):
        if self.path in ('/panel.css?v=121','/panel.js?v=121','/api_panel.js?v=121'):self.path=self.path.split('?')[0]
        if self.path=='/health':return self.reply(200,{'ok':True})
        if self.path=='/ws':return self.server.hub.serve(self)
        if not self.authorized():return self.challenge()
        if self.path=='/api/ws-ticket':return self.reply(200,{'ticket':self.server.hub.ticket()})
        if self.path=='/api/compare.csv':
            with self.server.feed.lock:data=self.server.feed.comparison.export()
            return self.reply(200,data,'text/csv; charset=utf-8')
        return super().do_GET()
    def do_POST(self):
        if not self.authorized():return self.challenge()
        if self.headers.get('Origin')!=self.server.origin or self.headers.get('Content-Type')!='application/json':return self.reply(403,{'error':'Forbidden'})
        try:
            n=int(self.headers.get('Content-Length',0))
            if not 0<n<=2048:raise ValueError()
            d=json.loads(self.rfile.read(n))
            if not isinstance(d,dict):raise ValueError()
            f=self.server.feed
            if self.path=='/api/start':f.start(d['asset'])
            elif self.path=='/api/stop':f.stop()
            elif self.path=='/api/scan':return self.reply(200,f.configure(d,scan=True))
            elif self.path=='/api/config':return self.reply(200,f.configure(d))
            elif self.path=='/api/reload':
                if f.asset:return self.reply(409,{'error':'Stop feed first'})
                f.load()
            else:return self.reply(404,{'error':'Not found'})
            return self.reply(200,{'ok':True})
        except (ValueError,KeyError,TypeError):return self.reply(400,{'error':'Invalid request'})
        except Exception:return self.reply(503,{'error':'Scanner unavailable'})
def main():
    key=os.environ.get('OTCFEED_API_KEY','').strip();pw=os.environ.get('DASHBOARD_PASSWORD','')
    if not key or len(pw)<12:raise SystemExit('Set OTCFEED_API_KEY and DASHBOARD_PASSWORD (12+ characters).')
    port=int(os.environ.get('PORT','8765'))
    server=ThreadingHTTPServer(('0.0.0.0',port),CloudHandler)
    server.password=pw;server.origin=(os.environ.get('RENDER_EXTERNAL_URL') or os.environ.get('DASHBOARD_ORIGIN') or f'http://localhost:{port}').rstrip('/')
    server.feed=CloudFeed(key)
    server.hub=StateHub(server.feed);server.feed.hub=server.hub
    threading.Thread(target=server.feed.load,daemon=True).start()
    threading.Thread(target=server.feed.watchdog,daemon=True).start()
    print('Pocket AI V12.1 Cloud running on port',port,flush=True)
    server.serve_forever()
if __name__=='__main__':main()
