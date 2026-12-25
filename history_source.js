"use strict";
// Local browser UI; the secret and upstream connection live in Python.
const LivePanel=(()=>{
 const auto=AutoScan.create(); let ledger={counts:{WIN:0,LOSS:0,TIE:0,VOID:0},rate:null,pending:null,recent:[],total:0,raw_count:0},registeredSeq=null,registrationError=''; let gen=-1,lastSeq=0,lastSec=null,lastAt=null,lastPrice=null,run=0,asset=null,history=[],liveMinute=null,closedShort={5:[],10:[]},building={5:null,10:null},note="Choose a Pocket Option OTC pair.",catalog=[],catalogError="", lastState=null;
 const now=()=>Date.now()/1000;
 const post=async(path,data)=>{const r=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});return r.json();};
 function reset(){auto.reset();lastSeq=0;lastSec=null;lastAt=null;lastPrice=null;run=0;history=[];liveMinute=null;closedShort={5:[],10:[]};building={5:null,10:null};}
 function shortBar(tf,t,p){
   const start=t-t%tf;let b=building[tf];
   if(!b||start!==b.time){if(b&&b.n===tf&&b.time+tf===start&&b.full){closedShort[tf].push(b);if(closedShort[tf].length>150)closedShort[tf].shift();}else if(b){closedShort[tf]=[];} b=building[tf]={time:start,open:p,high:p,low:p,close:p,n:0,full:t===start};}
   b.high=Math.max(b.high,p);b.low=Math.min(b.low,p);b.close=p;b.n++;
 }
 function mergeHistory(base){
  const map=new Map(base.map(b=>[b.time,b]));for(const b of history)map.set(b.time,b);history=[...map.values()].sort((a,b)=>a.time-b.time).slice(-150);
 }
 function latestContinuous(bars,tf){let i=bars.length-1;while(i>0&&bars[i].time-bars[i-1].time===tf)i--;return bars.slice(Math.max(0,i));}
 function historical(tf){
  let bars=tf===60?(liveMinute?[...history.filter(b=>b.time<liveMinute.time),liveMinute]:[]):(building[tf]?[...closedShort[tf],building[tf]]:[]);
  bars=latestContinuous(bars,tf).slice(-120);if(bars.length<8)return null;
  // Normalize actual quoted OHLC to the original chart-geometry strategy units.
  // No fabricated candle or timestamp. Convert results back to prices for display.
  const ranges=bars.slice(0,-1).map(b=>b.high-b.low).filter(x=>x>0).sort((a,b)=>a-b);
  if(!ranges.length)return null;const scale=20/ranges[Math.floor(ranges.length/2)],base=bars[0].open;
  const n=p=>(p-base)*scale,price=p=>p/scale+base;
  const h=ChartHistory.analyze(bars.map((b,i)=>({x:i*10,w:5,o:n(b.open),c:n(b.close),h:n(b.high),l:n(b.low)})));
  if(!h)return null;
  const zone=z=>z?{...z,lo:price(z.lo),hi:price(z.hi)}:null;
  return {...h,active:zone(h.active),recent:h.recent.map(zone),bars:h.bars.map(b=>({...b,o:price(b.o),c:price(b.c),h:price(b.h),l:price(b.l)}))};
 }
 function tf(){return Number(document.getElementById("tf").value);}
 async function consume(b){
   if(b.seq<=lastSeq)return;lastSeq=b.seq;
   const age=now()-b.at,t=Math.floor(b.at);if(age>2||age<-.5||lastSec!==null&&t<=lastSec)return;
   if(lastSec!==null&&t!==lastSec+1){auto.stop("Missing second · no gap filled.");closedShort={5:[],10:[]};building={5:null,10:null};run=0;}
   liveMinute=b;lastSec=t;lastAt=b.at;lastPrice=b.close;run++;
   shortBar(5,t,b.close);shortBar(10,t,b.close);auto.add(t,b.close,historical(tf()));
   const signal=auto.view(t).signal;
   if(["BUY","SELL"].includes(signal.status)&&signal.entryTime===t&&signal.entry===b.close&&registeredSeq!==b.seq){
    registeredSeq=b.seq;
    const d={generation:gen,seq:b.seq,direction:signal.status,tf:signal.tf,expiry:signal.expiry,evidence:signal.evidence,strategies:(signal.matches||[]).map(m=>m.name).join(" + ")||"Observed movement only",reason:signal.reason};
    try{const r=await post("/api/signal",d);if(r.outcomes)ledger=r.outcomes;registrationError=r.ok?"":"Signal not recorded: "+r.error;}catch{registrationError="Signal recording connection failed";}
   }
 }
 async function poll(){
   const response=await fetch("/api/state");if(!response.ok)throw Error("Local bridge unavailable");const s=await response.json();
   if(s.generation!==gen){reset();gen=s.generation;registeredSeq=null;registrationError='';}
   asset=s.asset;ledger=s.outcomes||ledger;mergeHistory(s.history||[]);
   if(s.payout?.active!==false){for(const b of s.events||[])await consume(b);}
   const age=lastAt==null?null:now()-lastAt;
   const fresh=asset!==null&&age!==null&&age>=-.5&&age<=1.5&&s.payout?.active!==false;
   if(!fresh&&run>0){auto.stop("API price stale or market inactive.");run=0;closedShort={5:[],10:[]};building={5:null,10:null};lastSec=null;}
   const payout=s.payout?.value;
   note=asset?s.status+(age===null?"":" · Price age: "+Math.max(0,age).toFixed(2)+"s")+(Number.isFinite(payout)?" · M1 payout: "+payout+"%":"")+(s.payout?.active===false?" · Market closed":""):"Chwazi pè OTC epi konekte.";
   if(catalogError)note=catalogError;
   lastState={connected:catalog.length>0,monitoring:!!asset,asset:catalog.find(c=>c.id===asset)?.name||asset,quote:fresh?String(lastPrice):null,quoteStatus:asset?s.status:"Waiting",fresh,run,note,auto:auto.view(now()),outcomes:{...ledger,warning:registrationError||ledger.warning},chartHistory:asset?historical(tf()):null};
   return lastState;
 }
 async function send(type,args={}){
   if(type==="state")return poll();
   if(type==="startMonitor")return post("/api/start",{asset:args.asset});
   if(type==="stop"||type==="stopMonitor")return post("/api/stop",{});
   if(type==="scan"){if(ledger.pending)return {ok:false,error:"Tann rezilta siyal anvan an."};if(!lastState?.fresh||now()-lastAt>1.5)return {ok:false,error:"Tann pri API fre."};registrationError="";return auto.request(args.tf,args.expiry,now(),historical(args.tf));}
   return {ok:false,error:"Unsupported action"};
 }
 async function init(){
   try{const d=await (await fetch("/api/symbols")).json();catalog=d.symbols||[];catalogError=d.error||"";const select=document.getElementById("asset");select.replaceChildren();for(const s of catalog.sort((a,b)=>a.name.localeCompare(b.name))){const o=document.createElement("option");o.value=s.id;o.textContent=s.name+(s.status==="LIVE"?"":" · "+s.status);select.append(o);}if(catalog.some(s=>s.id==="po.EURUSD_otc"))select.value="po.EURUSD_otc";}catch{catalogError="Local API bridge unavailable.";}
 }
 init();return {send,snapshotOutcomes:()=>ledger};
})();
