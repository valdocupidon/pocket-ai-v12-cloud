"use strict";
// Simulated result from observed API quote, not a broker trade or execution.
const Outcomes=(()=>{
 const MAX=5000,MAX_LATE=1.25;
 const key="pocket-ai-live-v11.1-outcomes";
 function create(storage=null){
  let records=[],pending=null,warning="",lastAt=null,lastSec=null;
  function save(){if(!storage)return;try{storage.setItem(key,JSON.stringify({records,pending}));}catch{warning="Istorik pa ka sove · ekspòte CSV anvan ou fèmen."}}
  try{const s=JSON.parse(storage?.getItem(key)||"null");if(s&&Array.isArray(s.records)){records=s.records.slice(-MAX);pending=s.pending||null;}}catch{warning="Istorik pa ka li."}
  function finish(result,reason,b=null){
   if(!pending)return;
   records.push({...pending,result,reason,exit_at:b?.at??null,exit_price:b?.close??null,late_seconds:b?Math.max(0,b.at-pending.target_at):null});
   if(records.length>MAX){records.shift();warning="Kenbe 5,000 dènye rezilta. Ekspòte pou konsève plis.";}
   pending=null;save();
  }
  if(pending)finish("VOID","Dashboard restarted before settlement");
  function interrupt(reason){finish("VOID",reason);lastAt=null;lastSec=null;}
  function tick(b){
   if(!Number.isFinite(b?.at)||!Number.isFinite(b?.close)||b.close<=0)return;
   const t=Math.floor(b.at);
   if(lastAt!==null&&b.at<=lastAt)return;
   if(lastSec!==null&&t>lastSec+1)interrupt("Missing second");
   lastAt=b.at;lastSec=t;
   if(!pending||b.at<pending.target_at)return;
   if(b.at-pending.target_at>MAX_LATE){finish("VOID","No timely expiry quote");return;}
   const d=Math.sign(b.close-pending.entry_price);
   finish(d===0?"TIE":d===(pending.direction==="BUY"?1:-1)?"WIN":"LOSS","First observed quote at/after target",b);
  }
  function start(signal,b,asset){
   if(pending||!["BUY","SELL"].includes(signal?.status)||!Number.isFinite(b?.at)||!Number.isFinite(b.close)||!asset||![5,10].includes(signal.expiry))return false;
   if(signal.entryTime!==Math.floor(b.at)||signal.entry!==b.close)return false;
   pending={asset,direction:signal.status,timeframe_sec:signal.tf,expiry_sec:signal.expiry,entry_at:b.at,entry_price:b.close,target_at:b.at+signal.expiry,evidence:signal.evidence||"",strategies:(signal.matches||[]).map(m=>m.name).join(" + ")||"Observed movement only",signal_reason:signal.reason||""};
   lastAt=b.at;lastSec=Math.floor(b.at);save();return true;
  }
  function snapshot(){
   const counts={WIN:0,LOSS:0,TIE:0,VOID:0};for(const r of records)if(r.result in counts)counts[r.result]++;
   const n=counts.WIN+counts.LOSS;
   return {counts,rate:n?100*counts.WIN/n:null,pending:pending?{...pending}:null,recent:records.slice(-5).reverse(),total:records.length,warning};
  }
  function csv(){
   const cols=["asset","direction","timeframe_sec","expiry_sec","entry_at","entry_price","target_at","exit_at","exit_price","late_seconds","result","evidence","strategies","signal_reason","reason"];
   const esc=v=>{let s=String(v??"");if(typeof v==="string"&&/^[=+@-]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
   return [cols.join(","),...records.map(r=>cols.map(k=>esc(r[k])).join(","))].join("\r\n")+"\r\n";
  }
  return {start,tick,interrupt,snapshot,csv};
 }
 return {create};
})();
if(typeof module!=="undefined")module.exports=Outcomes;
