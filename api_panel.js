"use strict";
const LivePanel=(()=>{
 let ledger={counts:{WIN:0,LOSS:0,TIE:0,VOID:0},rate:null,pending:null,recent:[],total:0,raw_count:0};
 let catalogLoaded=false,loading=false;
 async function post(path,data){const r=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});return r.json();}
 async function catalog(){if(loading)return;loading=true;try{const d=await (await fetch("/api/symbols")).json();if(!d.symbols.length)return;const s=document.getElementById("asset"),prev=s.value;s.replaceChildren();for(const a of d.symbols.sort((a,b)=>a.name.localeCompare(b.name))){const o=document.createElement("option");o.value=a.id;o.textContent=a.name+(a.status==="LIVE"?"":" · "+a.status);s.append(o);}s.value=prev||"po.EURUSD_otc";catalogLoaded=true;}finally{loading=false}}
 async function send(type,a={}){
  if(type==="state"){
   if(!catalogLoaded)catalog().catch(()=>{});
   const sent=performance.now();const r=await fetch("/api/state");if(!r.ok)throw Error("Cloud unavailable");const s=await r.json();ledger=s.outcomes||ledger;
   s.requestSeconds=(performance.now()-sent)/1000;const v=s.auto?.signal;
   if(v&&["BUY","SELL"].includes(v.status)&&((s.server_now-s.output?.at+s.requestSeconds)>3||s.requestSeconds>1.5)){v.status="STALE";v.reason="Network delay · signal no longer fresh";}
   if(s.assetId&&catalogLoaded)document.getElementById("asset").value=s.assetId;
   return s;
  }
  if(type==="startMonitor")return post("/api/start",{asset:a.asset});
  if(type==="stop"||type==="stopMonitor")return post("/api/stop",{});
  if(type==="scan")return post("/api/scan",a);
  if(type==="config")return post("/api/config",a);
  if(type==="reload"){catalogLoaded=false;return post("/api/reload",{});}
 }
 return {send,snapshotOutcomes:()=>ledger};
})();
