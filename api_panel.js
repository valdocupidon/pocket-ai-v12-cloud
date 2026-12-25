"use strict";
// A single private WS connection per visible dashboard. HTTP fallback is explicit.
const LivePanel=(()=>{
 let ledger={counts:{WIN:0,LOSS:0,TIE:0,VOID:0},rate:null,pending:null,recent:[],total:0,raw_count:0};
 let catalogLoaded=false,loading=false,lastCatalog=0,ws=null,connecting=false,nextConnect=0,backoff=1,latest=null,lastPush=0,lastPoll=0,polling=false,clock=[],pendingClock=new Map(),lastClock=0,listener=null;
 const epoch=()=> (performance.timeOrigin+performance.now())/1000;
 const ms=x=>Math.round(x*1000);
 const receivedRows=[],seen=new Set();
 let filtered=false;try{filtered=localStorage.getItem("pocket121_filter")==="on"}catch{}
 function estimate(){
   const now=performance.now();clock=clock.filter(c=>now-c.measured<30000);
   return clock.length?clock.reduce((a,b)=>a.rtt<=b.rtt?a:b):null;
 }
 function addClock(t0,t1,t2,t3){
   const rtt=t3-t0-(t2-t1);
   if(!Number.isFinite(rtt)||rtt<-.01||rtt>3)return;
   clock.push({offset:((t1-t0)+(t2-t3))/2,rtt:Math.max(0,rtt),measured:performance.now()});
 }
 function clockRequest(){
  if(ws?.readyState!==WebSocket.OPEN)return;
  const nonce=String(performance.now())+'-'+Math.random().toString(36).slice(2);
  const t0=epoch();pendingClock.set(nonce,t0);lastClock=performance.now();
  for(const [k,t] of pendingClock)if(t0-t>10)pendingClock.delete(k);
  ws.send(JSON.stringify({type:"clock",nonce}));
 }
 async function post(path,data){const r=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});return r.json();}
 async function catalog(){
  if(loading||performance.now()-lastCatalog<2500&&lastCatalog)return;
  loading=true;lastCatalog=performance.now();
  try{const d=await (await fetch("/api/symbols",{cache:"no-store"})).json();if(!d.symbols.length)return;
   const s=document.getElementById("asset"),prev=s.value;s.replaceChildren();
   for(const a of d.symbols.sort((a,b)=>a.name.localeCompare(b.name))){const o=document.createElement("option");o.value=a.id;o.textContent=a.name+(a.status==="LIVE"?"":" · "+a.status);s.append(o);}
   s.value=latest?.state.assetId||prev||"po.EURUSD_otc";catalogLoaded=true;
  }finally{loading=false}
 }
 function current(){
  if(!latest)return null;
  const s=structuredClone(latest.state),now=epoch(),delta=now-latest.received,cal=latest.mode==="WS"?estimate():latest.cal;
  const output=s.output,v=s.auto?.signal;
  // Clock estimate is NTP-style; RTT/2 is uncertainty for asymmetric paths.
  const latency=output&&cal?{ageMs:ms(now+cal.offset-output.at),receiveAgeMs:ms(latest.received+cal.offset-output.at),deliveryMs:ms(latest.received+cal.offset-output.published_at),rttMs:ms(cal.rtt),uncertaintyMs:ms(cal.rtt/2),serverMs:ms(output.published_at-output.at)}:null;
  const expired=(latest.mode==="WS"&&ws?.readyState!==WebSocket.OPEN)||delta>1.6||!cal||cal.rtt>1.5||!latency||latency.ageMs+latency.uncertaintyMs>3000||latency.ageMs< -latency.uncertaintyMs-100;
  if(delta>1.6){s.fresh=false;s.quote=null;s.note="Connection slow / reconnecting";}
  if(v&&["BUY","SELL"].includes(v.status)&&expired){v.status="STALE";v.reason="Signal stale or device clock not synchronized";}
  // Optional display-only shadow filter. The server keeps logging all rule signals.
  if(filtered&&v&&["BUY","SELL"].includes(v.status)){
   const names=(v.matches||[]).map(x=>String(x.name).split(" · ")[0]);
   if(!names.some(n=>["Dynamic Momentum","Trend Momentum","Dynamic Rejection"].includes(n))){v.status="WAIT";v.reason="Filtered view · no Momentum/Rejection confirmation";}
  }
  s.filteredView=filtered;
  s.transport=latest.mode==="WS"&&ws?.readyState===WebSocket.OPEN?"WebSocket":latest.mode==="HTTP"?"HTTP fallback":"Reconnecting";
  s.latency=latency;s.clockReady=!!cal;s.requestSeconds=cal?.rtt??null;
  return s;
 }
 function emit(){
  const s=current();if(!s)return;
  ledger=s.outcomes||ledger;
  if(s.assetId&&catalogLoaded)document.getElementById("asset").value=s.assetId;
  if(!catalogLoaded)catalog().catch(()=>{});
  const o=s.output,v=s.auto?.signal,m=s.latency;
  // Record only the first visible delivery on this device; repeated snapshots are not new signals.
  if(document.visibilityState==="visible"&&o&&["BUY","SELL"].includes(v?.status)&&s.fresh&&m&&!seen.has(o.id)){
   seen.add(o.id);
   receivedRows.push({signal_id:o.id,asset:o.asset,direction:o.direction,transport:s.transport,device_received_at:latest.received,signal_presented_at:epoch(),provider_at:o.at,published_at:o.published_at,signal_age_ms:m.ageMs,received_age_ms:m.receiveAgeMs,delivery_estimate_ms:m.deliveryMs,rtt_ms:m.rttMs,clock_uncertainty_ms:m.uncertaintyMs,server_publication_ms:m.serverMs});
   if(receivedRows.length>5000)receivedRows.shift();
  }
  listener?.(s);
 }
 async function connect(){
  if(connecting||ws?.readyState===WebSocket.OPEN||ws?.readyState===WebSocket.CONNECTING||performance.now()<nextConnect)return;
  connecting=true;
  try{
   const r=await fetch("/api/ws-ticket",{cache:"no-store",signal:AbortSignal.timeout(5000)});if(!r.ok)throw Error();
   const {ticket}=await r.json();if(!ticket)throw Error();
   const url=new URL("/ws",location.href);url.protocol=location.protocol==="https:"?"wss:":"ws:";
   const socket=new WebSocket(url,ticket);ws=socket;
   const timer=setTimeout(()=>{if(socket.readyState!==WebSocket.OPEN)socket.close()},5000);
   socket.onopen=()=>{clearTimeout(timer);backoff=1;lastPush=performance.now();clock=[];pendingClock.clear();clockRequest();};
   socket.onmessage=e=>{
    if(ws!==socket)return;const t3=epoch();let m;try{m=JSON.parse(e.data)}catch{return;}
    if(m.type==="clock"){const t0=pendingClock.get(m.nonce);pendingClock.delete(m.nonce);if(t0!==undefined)addClock(t0,m.recv,m.sent,t3);emit();return;}
    if(m.type==="state"){lastPush=performance.now();latest={state:m.state,received:t3,mode:"WS"};emit();}
   };
   socket.onerror=()=>socket.close();
   socket.onclose=()=>{clearTimeout(timer);if(ws===socket){ws=null;nextConnect=performance.now()+backoff*1000;backoff=Math.min(15,backoff*2);clock=[];pendingClock.clear();emit();}};
  }catch{nextConnect=performance.now()+backoff*1000;backoff=Math.min(15,backoff*2);}
  finally{connecting=false;}
 }
 async function fallback(){
  if(polling||performance.now()-lastPoll<850)return;
  polling=true;lastPoll=performance.now();
  try{
   const t0=epoch(),r=await fetch("/api/state",{cache:"no-store",signal:AbortSignal.timeout(4500)});if(!r.ok)throw Error();
   const s=await r.json(),t3=epoch();
   if(ws?.readyState===WebSocket.OPEN&&latest?.mode==="WS")return;
   const rtt=t3-t0,cal={rtt,offset:s.server_now-(t0+t3)/2};
   latest={state:s,received:t3,mode:"HTTP",cal};emit();
  }catch{/* current() expires the last displayed price/signal */}
  finally{polling=false;}
 }
 function tick(){
  if(!catalogLoaded)catalog().catch(()=>{});
  if(ws?.readyState===WebSocket.OPEN){
   if(performance.now()-lastPush>2600){ws.close();fallback();}
   else if(performance.now()-lastClock>3500)clockRequest();
  }else{connect();fallback();}
  return current();
 }
 function exportLatency(){
  const fields=["signal_id","asset","direction","transport","device_received_at","signal_presented_at","provider_at","published_at","signal_age_ms","received_age_ms","delivery_estimate_ms","rtt_ms","clock_uncertainty_ms","server_publication_ms"];
  const csv=[fields.join(","),...receivedRows.map(r=>fields.map(k=>JSON.stringify(r[k]??"")).join(","))].join("\n");
  const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));const a=document.createElement("a");a.href=url;a.download="POCKET_AI_LATENCY_V121_"+new Date().toISOString().slice(0,10)+".csv";a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);
 }
 async function send(type,a={}){
  if(type==="state")return tick();
  if(type==="startMonitor")return post("/api/start",{asset:a.asset});
  if(type==="stop"||type==="stopMonitor")return post("/api/stop",{});
  if(type==="scan")return post("/api/scan",a);
  if(type==="config")return post("/api/config",a);
  if(type==="reload"){catalogLoaded=false;lastCatalog=0;return post("/api/reload",{});}
 }
 return {send,tick,setFilter(value){filtered=!!value;try{localStorage.setItem("pocket121_filter",filtered?"on":"off")}catch{};emit();},getFilter:()=>filtered,subscribe(fn){listener=fn;tick();},snapshotOutcomes:()=>ledger,exportLatency,latencyCount:()=>receivedRows.length};
})();
