import os,tempfile,time,unittest, threading, urllib.request, urllib.error, base64, json
from unittest.mock import patch
from cloud import CloudFeed, CloudHandler, ThreadingHTTPServer
class ResearchTest(unittest.TestCase):
    def test_end_to_end(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ,{'RESULTS_DIR':folder}):
            f=CloudFeed('otcf_test_only');base=1800000000; f.asset='po.TEST_otc';f.symbols={f.asset:{'id':f.asset,'name':'Test OTC','status':'LIVE'}}
            try:
                for i in range(42):
                    t=base+i+.15;price=1+i*.00001
                    b=dict(at=t,received_at=t+.07,seq=i+1,time=int(t)//60*60,open=1,high=price+.00001,low=1,close=price)
                    with patch('time.time',return_value=t+.07):
                        f.events.append(b);f.paper.observe(f.asset,b);f.on_quote(f.asset,b)
                        if i==12:self.assertTrue(f.configure({'tf':60,'expiry':5},scan=True)['ok'])
                self.assertEqual(len(f.paper.records),1)
                self.assertEqual(f.paper.records[0]['result'],'WIN')
                self.assertEqual(len(f.comparison.rows),6)
                self.assertTrue(all(r['result']=='WIN' for r in f.comparison.rows))
                self.assertEqual(f.comparison.pending,[])
                server=ThreadingHTTPServer(('127.0.0.1',0),CloudHandler);server.feed=f;server.password='test-password-long';server.origin='http://localhost'
                threading.Thread(target=server.serve_forever,daemon=True).start()
                url='http://127.0.0.1:'+str(server.server_port)
                try:
                    with self.assertRaises(urllib.error.HTTPError) as err:urllib.request.urlopen(url+'/api/state')
                    self.assertEqual(err.exception.code,401)
                    self.assertEqual(urllib.request.urlopen(url+'/health').status,200)
                    req=urllib.request.Request(url+'/api/state',headers={'Authorization':'Basic '+base64.b64encode(b'valdo:test-password-long').decode()})
                    self.assertEqual(json.load(urllib.request.urlopen(req))['outcomes']['counts']['WIN'],1)
                finally:server.shutdown();server.server_close()
            finally:f.engine.proc.terminate();f.engine.proc.wait();f.engine.proc.stdin.close();f.engine.proc.stdout.close()
if __name__=='__main__':unittest.main()
