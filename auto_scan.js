"use strict";
// On demand only. Rule directions stay frozen; never compare stale votes.
const AutoScan=(()=>{
 const READ_WINDOW_SECONDS=3; // UI freshness threshold only; not a validated entry deadline.
 const names={confirmation:"Dynamic Momentum",breakout:"Dynamic Breakout",rejection:"Dynamic Rejection",power:"Power + S/R",repeat:"Repeat Pattern"};
 // Experimental rolling trend strength. Not a probability or a predicted return.
 function trendMomentum(prices){
  if(prices.length<8)return {dir:0,efficiency:0,same:0,moves:0};
  const w=prices.slice(-11),prior=prices.slice(-31,-w.length);
  const changes=w.slice(1).map((v,i)=>v-w[i]),net=w.at(-1)-w[0],dir=Math.sign(net);
  const path=changes.reduce((sum,x)=>sum+Math.abs(x),0);
  const same=changes.filter(x=>Math.sign(x)===dir&&x!==0).length;
  const reference=prior.slice(1).map((v,i)=>Math.abs(v-prior[i])).filter(x=>x>0);
  const steps=(reference.length>=4?reference:changes.map(Math.abs).filter(x=>x>0)).sort((a,b)=>a-b);
  const typical=steps.length?steps[Math.floor(steps.length/2)]:0;
  const efficiency=path?Math.abs(net)/path:0;
  const eps=Number.EPSILON*Math.max(1,Math.abs(w.at(-1)))*8;
  const strong=dir!==0&&same/changes.length>=.7&&efficiency>=.8&&Math.abs(net)+eps>=5*typical&&typical>0&&changes.slice(-2).every(x=>Math.sign(x)===dir);
  return {dir:strong?dir:0,efficiency,same,moves:changes.length};
 }
 function create(){
  const dynamic=DynamicSR.create({signalOnly:true});
  let hist,last,armed,signal;
  function reset(){dynamic.reset();hist=[];last=null;armed=null;signal={status:"READY",reason:"Tann 3 pri API fre pou kòmanse.",matches:[]};}
  function stop(reason){dynamic.stop(reason);hist=[];last=null;
   if(signal.status==="BUY"||signal.status==="SELL")signal={...signal,status:"STALE",reason};
   else if(armed)signal={...signal,status:"WAIT",reason};
   armed=null;
  }
  function advance(epoch){
   if(armed&&epoch>armed.deadline+.8){armed=null;signal={status:"WAIT",reason:"Pa gen konfimasyon nan tan scan nan.",matches:[]};}
   if(["BUY","SELL"].includes(signal.status)&&epoch>=signal.end)signal={...signal,status:"EXPIRED",reason:"Observation window ended."};
  }
  function add(t,price,history=null){
   price=Number(price);if(!Number.isSafeInteger(t)||!Number.isFinite(price)||price<=0)return;
   if(last!==null&&t<=last)return;
   if(last!==null&&t!==last+1)stop("Missing second · scan cancelled and zone reset.");
   last=t;hist.push(price);if(hist.length>41)hist.shift();dynamic.add(t,price);advance(t);
   if(!armed||t<armed.first)return;
   const q=armed,checks=[];
   const evaluateNow=q.rapid?t>=q.first+2&&t<=q.deadline:t===q.nextDynamic;
   const fastNow=q.rapid&&t>=q.first&&t<=q.deadline;
   if(evaluateNow||fastNow){
    const d=q.rapid?dynamic.rapid(q.tf,t,hist.slice(-3)):dynamic.aligned(q.tf,t);
    if(d)for(const [key,dir] of Object.entries(d.dirs))if(dir)checks.push({key,name:names[key],dir,group:d.group,source:"sampled"});
    for(const key of ["breakout","rejection"]){const r=d?.old?.find(x=>x.key===key);if(r)checks.push({key,name:names[key]+" · Ansyen pri "+r.level,dir:r.dir,source:"historical",zoneAge:r.age,level:r.level});}
    // Historical chart zones are optical observations, not exact numerical OHLC.
    // Require three fresh consecutive numeric API samples agreeing with the reaction.
    if(hist.length>=3&&history?.reactions?.length){
     const [a,b,c]=hist.slice(-3),dir=Math.sign(c-a);
     if(dir&&Math.sign(b-a)===dir&&Math.sign(c-b)===dir){
      for(const key of ["breakout","rejection","confirmation"]){
       const r=history.reactions.find(x=>x.key===key&&x.dir===dir);
       if(r)checks.push({key,name:names[key]+(r.age===0?" · Zòn vizib aktyèl":" · Zòn pase ("+r.age+" bouji)"),dir,source:r.age===0?"visual-current":"historical",zoneAge:r.age});
      }
     }
    }
   }
   if((q.rapid?(evaluateNow||fastNow):t===q.nextPower)&&hist.length===41){const dir=PowerPaper.conditionDirection(hist,"C");if(dir)checks.push({key:"power",name:names.power,dir});}
   if(!evaluateNow&&!fastNow)return;
   const trend=trendMomentum(hist);
   if(trend.dir)checks.push({key:"confirmation",name:"Trend Momentum · FÒ ("+trend.same+"/"+trend.moves+" menm sans)",dir:trend.dir,source:"trend"});
   const [a,b,c]=hist.slice(-3),dir=Math.sign(c-a);
   const coherent=dir!==0&&Math.sign(b-a)===dir&&Math.sign(c-b)===dir;
   // Repeat-pattern direction is a separate experimental optical context.
   // It can qualify only when current API movement agrees and after three
   // new samples, not as a standalone 5/10-second prediction.
   const repeat=history?.repeat;
   // Repeated formation is contextual, measured over the next whole candle.
   // Do not let it veto a directly observed zone reaction at another horizon.
   const directZone=coherent&&checks.some(x=>x.dir===dir&&(["visual-current","historical"].includes(x.source)||(x.source==="sampled"&&["breakout","rejection"].includes(x.key))));
   const repeatOpposes=repeat?.matches>=3&&repeat?.dir===-dir;
   if(evaluateNow&&repeat?.dir&&repeat.matches>=3&&!(directZone&&repeatOpposes))checks.push({key:"repeat",name:names.repeat+" · "+repeat.matches+" fòm pase",dir:repeat.dir,source:"repeat"});
   // An observed movement is not a strategy-confirmed signal. Compare its
   // two-second change with normal one-second movement before this window.
   const prior=hist.slice(-18,-3),steps=prior.slice(1).map((p,i)=>Math.abs(p-prior[i])).filter(x=>x>0).sort((a,b)=>a-b);
   const typical=steps.length?steps[Math.floor(steps.length/2)]:0;
   const clear=coherent&&Math.abs(c-a)+Number.EPSILON*Math.max(1,Math.abs(c))*4>=2*typical;
   const up=checks.some(c=>c.dir>0),down=checks.some(c=>c.dir<0),conflict=up&&down;
   const ruleDir=up&&!down?1:down&&!up?-1:0;
   const visualConflict=coherent&&(history?.reactions?.some(r=>r.dir===-dir)||(repeatOpposes&&!directZone));
   const agrees=coherent&&ruleDir===dir&&!visualConflict;
   const candidate=agrees;
   // A direct early reading is allowed only for a strong trend or a detected
   // historical reaction, with coherent fresh movement and no contrary rules.
   // The newest sample must be after the scan; the preceding two can predate it.
   const fast=!evaluateNow&&agrees&&checks.some(c=>c.source==="trend"||c.source==="historical"||c.source==="visual-current");
   if(!evaluateNow&&!fast)return;
   if(candidate){
    armed=null;
    signal={status:dir>0?"BUY":"SELL",evidence:agrees?"rules":"observed",
     reason:agrees?(directZone&&repeatOpposes?"Reyaksyon zòn aktif · Repeat Pattern kontrè.":checks.some(c=>c.source==="visual-current")?"Reyaksyon sou zòn dinamik vizib.":checks.some(c=>c.source==="historical")?"Reyaksyon sou ansyen zòn.":checks.some(c=>c.source==="repeat")?"Mouvman ki repete · API nan menm sans.":checks.some(c=>c.source==="trend")?"Trend Momentum fò · mouvman API konfime menm sans.":"Règ yo ak mouvman API nan menm direksyon."):"Mouvman API klè · pa gen règ ki konfime li.",
     matches:checks,fast,entry:price,entryTime:t,end:t+q.expiry,expiry:q.expiry,tf:q.tf};
   }else if(t>=q.deadline){
    armed=null;signal={status:"WAIT",reason:conflict||visualConflict?"Règ oswa grafik la pa dakò.":checks.length?"Mouvman ak règ yo pa dakò.":"Mouvman fèb, plat oswa melanje.",matches:checks,tf:q.tf,expiry:q.expiry};
   }
  }
  function request(tf,expiry,epoch,history=null){
   advance(epoch);
   if(![5,10,60].includes(tf)||![5,10].includes(expiry))return {ok:false,error:"Invalid candle or expiry."};
   if(armed||["BUY","SELL"].includes(signal.status))return {ok:false,error:"One scan already active."};
   if(last===null||epoch-last>1.5)return {ok:false,error:"Waiting for fresh optical quotes."};
   if(hist.length<3)return {ok:false,error:"Tann omwen 3 pri API fre."};
   // Rolling scan on every selected timeframe, using three fresh samples.
   const next=(Math.floor((epoch-2)/tf)+1)*tf+2,powerNext=(Math.floor(epoch/expiry)+1)*expiry;
   const first=Math.floor(epoch)+1,rapid=true,deadline=first+4;
   armed={tf,expiry,first,deadline,nextDynamic:next,nextPower:powerNext,rapid};signal={status:"SCANNING",reason:"Analize mouvman ak 5 règ yo; jiska 5s.",matches:[],tf,expiry,scanSeconds:rapid?5:Math.max(tf,expiry)};return {ok:true};
  }
  function view(epoch){advance(epoch);const directional=["BUY","SELL"].includes(signal.status),age=Number.isFinite(signal.entryTime)?Math.max(0,epoch-signal.entryTime):null;return {frames:dynamic.view(epoch).frames,warmup:hist.length,trend:trendMomentum(hist),signal:{...signal,age,readWindow:READ_WINDOW_SECONDS,readRemaining:directional&&age!==null?Math.max(0,READ_WINDOW_SECONDS-age):null,active:!!(armed||["BUY","SELL"].includes(signal.status)),remaining:armed?Math.max(0,armed.deadline-epoch):["BUY","SELL"].includes(signal.status)?Math.max(0,signal.end-epoch):null}};}
  reset();return {reset,stop,add,request,view};
 }
 return {create,trendMomentum};
})();
if(typeof module!=="undefined")module.exports=AutoScan;
