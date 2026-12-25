"use strict";
// Frozen experimental rules, same as the prior five-file research.
// 1 Hz sampled prices; no interpolation, no broker OHLC or orders.
const DynamicSR=(()=>{
 const frames=[5,10,60],expiries=[5,10],rules=["breakout","confirmation","rejection"];
 const sign=Math.sign,empty=()=>({WIN:0,LOSS:0,TIE:0,WAIT:0,VOID:0});
 const makeCounts=()=>Object.fromEntries(["third","later"].map(g=>[g,Object.fromEntries(expiries.map(e=>[e,Object.fromEntries(rules.map(r=>[r,empty()]))]))]));
 function directions(zone,prices){
  const {lo,hi,d2}=zone,span=hi-lo;
  if(span<=0||prices.length!==3)return Object.fromEntries(rules.map(r=>[r,0]));
  const [a,b,c]=prices,d=sign(c-a),last=sign(c-b);
  const bull=Math.min(...prices)<=lo+.1*span&&c>=lo+.2*span&&d===1&&last===1;
  const bear=Math.max(...prices)>=hi-.1*span&&c<=hi-.2*span&&d===-1&&last===-1;
  return {breakout:c>hi&&d===1&&last===1?1:c<lo&&d===-1&&last===-1?-1:0,confirmation:d===d2&&last===d2?d2:0,rejection:Number(bull)-Number(bear)};
 }
 const barSummary=b=>b?.prices.length?{open:b.prices[0]/1e7,close:b.prices.at(-1)/1e7,high:Math.max(...b.prices)/1e7,low:Math.min(...b.prices)/1e7,samples:b.prices.length}:null;
 function create({signalOnly=false}={}){
  let states,last,manual,manualStats,arm,paper;
  function reset(){states=Object.fromEntries(frames.map(tf=>[tf,{tf,bar:null,prev:null,zone:null,oldZones:[],age:0,zones:0,stats:makeCounts(),pending:[]} ]));last=null;manual={status:"READY",reason:"Wait for two complete opposite candles."};manualStats=Object.fromEntries(frames.map(tf=>[tf,Object.fromEntries(expiries.map(e=>[e,Object.fromEntries(rules.map(r=>[r,empty()]))]))]));arm=null;paper=null;}
  function manualResult(status,reason,extra={}){const q=paper||arm;if(q&&!signalOnly)manualStats[q.tf][q.expiry][q.rule][status]++;manual={...manual,status,reason,...extra};paper=null;arm=null;}
  function invalidate(reason){for(const s of Object.values(states)){for(const q of s.pending)s.stats[q.group][q.expiry][q.rule].VOID++;s.pending=[];s.bar=null;s.prev=null;s.zone=null;s.oldZones=[];s.age=0;}if(paper)manualResult(signalOnly?"STALE":"VOID",reason);if(arm)manualResult("WAIT",reason);last=null;}
  function advance(epoch){if(arm&&epoch>arm.target+.8)manualResult("WAIT","Missing sample at the selected candle boundary.");if(paper&&signalOnly&&epoch>=paper.end)manualResult("EXPIRED","Observation window ended.");else if(paper&&epoch>paper.end+.8)manualResult("VOID","Missing price at expiry.");}
  function add(t,price){
   const p=Math.round(Number(price)*1e7);
   if(!Number.isSafeInteger(t)||!Number.isSafeInteger(p)||p<=0)return;
   if(last!==null&&t<=last)return;
   if(last!==null&&t!==last+1)invalidate("Missing second · zone reset.");
   last=t;
   if(paper&&t===paper.end){if(signalOnly)manualResult("EXPIRED","Observation window ended.");else{let d=sign(p-paper.entry);manualResult(d===0?"TIE":d===paper.dir?"WIN":"LOSS","Recorded-price paper outcome.",{exit:p/1e7});}}
   if(arm&&t>arm.target)manualResult("WAIT","Missed entry boundary.");
   for(const s of Object.values(states)){
    for(const q of [...s.pending])if(t===q.end){let d=sign(p-q.entry);s.stats[q.group][q.expiry][q.rule][!q.dir?"WAIT":d===0?"TIE":d===q.dir?"WIN":"LOSS"]++;s.pending.splice(s.pending.indexOf(q),1);}
    const tf=s.tf,start=t-t%tf;
    if(!s.bar||s.bar.start!==start){
     const old=s.bar;
     if(old&&old.start===start-tf&&old.prices.length===tf&&old.full){
      const a=s.prev,b=old.prices;
      if(a&&sign(a.at(-1)-a[0])*sign(b.at(-1)-b[0])===-1){if(s.zone){s.oldZones.push(s.zone);if(s.oldZones.length>64)s.oldZones.shift();}s.zone={lo:Math.min(...a,...b),hi:Math.max(...a,...b),d2:sign(b.at(-1)-b[0]),start};s.age=0;s.zones++;}
      s.prev=b;
     }else{s.prev=null;s.zone=null;s.oldZones=[];s.age=0;}
     if(s.zone)s.age++;
     s.bar={start,full:t===start,prices:[]};
    }
    s.bar.prices.push(p);
    if(t===start+2){
     const valid=s.zone&&s.bar.full&&s.bar.prices.length===3;
     const dirs=valid?directions(s.zone,s.bar.prices):null;
     const group=s.age===1?"third":"later";
     if(dirs&&!signalOnly)for(const expiry of expiries)for(const rule of rules)s.pending.push({group,expiry,rule,dir:dirs[rule],end:t+expiry,entry:p});
     if(arm&&arm.tf===tf&&arm.target===t){
      if(!dirs||!dirs[arm.rule])manualResult("WAIT",!dirs?"No active zone / missing candle samples.":"Selected rule not confirmed.",{group:valid?group:null});
      else{const q=arm;paper={...q,dir:dirs[q.rule],end:t+q.expiry,entry:p};arm=null;manual={status:paper.dir>0?"BUY":"SELL",reason:(signalOnly?"Experimental directional reading · ":"Experimental paper entry · ")+group,group,entry:p/1e7,expiry:q.expiry,end:paper.end,rule:q.rule,tf};}
     }
    }
   }
  }
  function request(tf,expiry,rule,epoch){
   advance(epoch);
   if(!frames.includes(tf)||!expiries.includes(expiry)||!rules.includes(rule))return {ok:false,error:"Invalid test settings."};
   if(arm||paper)return {ok:false,error:"A scan is already active."};
   if(last===null||epoch-last>1.5)return {ok:false,error:"Waiting for fresh optical samples."};
   if(!states[tf].zone)return {ok:false,error:"Wait until two complete opposite candles create a zone."};
   const start=Math.floor((epoch-2)/tf)*tf+tf,target=start+2;
   arm={tf,expiry,rule,target};manual={status:"SCANNING",reason:"Waiting for next candle + 2 seconds.",tf,expiry,rule,target};return {ok:true};
  }
  function view(epoch){advance(epoch);return {frames:Object.fromEntries(frames.map(tf=>{const s=states[tf];return [tf,{zone:s.zone?{lo:s.zone.lo/1e7,hi:s.zone.hi/1e7,d2:s.zone.d2,start:s.zone.start,age:s.age}:null,zones:s.zones,oldCount:s.oldZones.length,bar:barSummary(s.bar),stats:s.stats}];})),manual:{...manual,active:!!(arm||paper),remaining:arm?Math.max(0,arm.target-epoch):paper?Math.max(0,paper.end-epoch):null,stats:manualStats}};}
  // Exact same frozen rule evaluation at the original aligned observation.
  function aligned(tf,t){
   const s=states[tf];if(!s||last!==t||!s.bar?.full||s.bar.start+2!==t||s.bar.prices.length!==3)return null;
   return evaluate(s,s.bar.prices);
  }
  // Rolling M1 reading: the three prices are fresh samples, not completed M1 bars.
  function rapid(tf,t,prices){
   const s=states[tf];if(!s||last!==t||!Array.isArray(prices)||prices.length!==3)return null;
   const p=prices.map(x=>Math.round(Number(x)*1e7));if(!p.every(x=>Number.isSafeInteger(x)&&x>0))return null;
   return evaluate(s,p);
  }
  function evaluate(s,prices){
   const tf=s.tf,[a,b,c]=prices,dir=sign(c-a),old=[];
   if(dir&&sign(b-a)===dir&&sign(c-b)===dir){
    for(const z of s.oldZones){
     const span=z.hi-z.lo;if(span<4)continue;
     const m=Math.max(1,Math.round(span*.1));
     // Actual sampled prices must approach/cross an old boundary and remain near it.
     const breakout=dir>0?a<=z.hi&&c>=z.hi+m&&c<=z.hi+4*m:a>=z.lo&&c<=z.lo-m&&c>=z.lo-4*m;
     const rejection=dir>0?a>=z.lo-2*m&&a<=z.lo+m&&c>=z.lo+2*m&&c<=z.lo+4*m:a<=z.hi+2*m&&a>=z.hi-m&&c<=z.hi-2*m&&c>=z.hi-4*m;
     for(const [key,hit,level] of [["breakout",breakout,dir>0?z.hi:z.lo],["rejection",rejection,dir>0?z.lo:z.hi]])if(hit)old.push({key,dir,level:level/1e7,age:Math.floor((s.bar.start-z.start)/tf)+1,distance:Math.abs(c-level)});
    }
    old.sort((a,b)=>a.distance-b.distance||a.age-b.age);
   }
   return {dirs:s.zone?directions(s.zone,prices):{},old,group:s.age===1?"third":"later"};
  }
  reset();return {reset,add,view,request,aligned,rapid,stop:invalidate};
 }
 return {create,directions};
})();
if(typeof module!=="undefined")module.exports=DynamicSR;
