"use strict";
// Experimental paper-only implementation of the fixed V5.7 Power Momentum rule.
// Uses only captured past prices; no broker order integration.
const PowerPaper=(()=>{
 const empty=()=>({wins:0,losses:0,ties:0,wait:0,void:0});
 function direction(prices){
  if(prices.length!==11)return 0;
  const first=prices[0],last=prices[10],net=last-first;
  const path=prices.slice(1).reduce((sum,p,i)=>sum+Math.abs(p-prices[i]),0);
  const span=Math.max(...prices)-Math.min(...prices);
  return path>0&&span>0&&Math.abs(net)/path>=.65&&Math.abs(net)/span>=.7?Math.sign(net):0;
 }
 // Shared by the original replay and the on-demand scanner.
 function conditionDirection(history,condition="legacy",retracement=false){
  if(history.length!==(condition==="legacy"?11:41))return 0;
  const price=history.at(-1);
   const base=direction(history.slice(-11));
   // Frozen exploratory filter: the final observed one-second move is flat
   // or opposite to the original momentum direction. It is not validated.
   let dir=retracement&&base*(history.at(-1)-history.at(-2))>0?0:base;
   // Frozen, exploratory conditions for V8.2. The prior range excludes the
   // entire 11-price momentum window. All four comparators share the warmup.
   if(condition!=="legacy"&&dir){
    const prior=history.slice(0,30),lo=Math.min(...prior),hi=Math.max(...prior),range=hi-lo;
    const avg=a=>a.reduce((s,x)=>s+x,0)/a.length;
    const trend=range>0&&dir*(avg(prior.slice(20))-avg(prior.slice(0,10)))>=.2*range;
    const clearance=dir>0?hi-price:price-lo;
    // Sampled prior extrema proxy; keep distance from opposing extreme, or
    // permit a clear breakout beyond it. Not confirmed broker S/R levels.
    const sr=range>0&&(clearance>=.1*range||clearance<=-.1*range);
    if((condition==="B"||condition==="D")&&!trend)dir=0;
    if((condition==="C"||condition==="D")&&!sr)dir=0;
   }
  return dir;
 }
 function create({expiries=[5,10,15],retracement=false,condition="legacy"}={}){
  const horizon=condition==="legacy"?11:41;
  let history=[],last=null,rows={},pending={};
  function reset(){history=[];last=null;rows=Object.fromEntries(expiries.map(e=>[e,empty()]));pending={};}
  function finish(){for(const expiry of expiries)if(pending[expiry]){rows[expiry].void++;delete pending[expiry];}}
  function add(t,price){
   price=Number(price);
   if(!Number.isSafeInteger(t)||!Number.isFinite(price)||price<=0||(last!==null&&t<=last))return;
   // A missing observation invalidates every outstanding window, even if the
   // endpoint eventually appears. Never interpolate or forward-fill a quote.
   if(last!==null&&t!==last+1){finish();history=[];}
   last=t;
   for(const expiry of expiries){
    const p=pending[expiry];
    if(p&&t===p.end){
     const move=Math.sign(price-p.entry);const r=rows[expiry];
     r[!p.dir?"wait":!move?"ties":move===p.dir?"wins":"losses"]++;
     delete pending[expiry];
    }
   }
   history.push(price);if(history.length>horizon)history.shift();
   if(history.length!==horizon)return;
   const dir=conditionDirection(history,condition,retracement);
   for(const expiry of expiries)if(t%expiry===0)pending[expiry]={entry:price,dir,end:t+expiry};
  }
  function snapshot(){
   return expiries.map(expiry=>({...rows[expiry],expiry,pending:pending[expiry]?.dir?1:0,direction:pending[expiry]?.dir||0,end:pending[expiry]?.end??null}));
  }
  reset();return {reset,add,finish,snapshot};
 }
 return {create,direction,conditionDirection};
})();
