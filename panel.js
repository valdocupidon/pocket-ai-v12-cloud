"use strict";
const el=id=>document.getElementById(id),send=(type,extra={})=>LivePanel.send(type,extra);
let current=null,acting=false,busy=false,expiry=5;
const fmt=p=>p==null?"—":Number(p).toLocaleString("en-US",{minimumFractionDigits:0,maximumFractionDigits:7,useGrouping:false});
function drawHistory(h){
 const cv=el("historyChart"),ctx=cv.getContext("2d"),w=cv.width,hg=cv.height;
 ctx.clearRect(0,0,w,hg);ctx.fillStyle="#0d1825";ctx.fillRect(0,0,w,hg);
 el("histBars").textContent=h?.closed??"—";el("histZones").textContent=h?.count??"—";
 const list=el("historyRows");list.replaceChildren();
 const r=h?.repeat;
 el("repeatStatus").textContent=r?.matches?"Repeat: "+r.matches+" fòm · "+r.up+" ↑ / "+r.down+" ↓ / "+r.flat+" plat"+(r.dir?(r.dir>0?" · ↑":" · ↓"):" · pa klè"):"Repeat Pattern: pa gen ase fòm.";
 if(!h||!h.bars?.length){el("historyStatus").textContent="Tann ase bouji API san twou.";return;}
 const bars=h.bars,active=h.active,hi=Math.max(...bars.map(b=>b.h),active?.hi??-Infinity),lo=Math.min(...bars.map(b=>b.l),active?.lo??Infinity);
 const y=p=>12+(hi-p)*120/Math.max(Number.EPSILON,hi-lo),dx=(w-16)/bars.length,x=i=>8+(i+.5)*dx;
 if(active){
  const zoneStart=bars.findIndex(b=>b.index>=active.index-1),left=zoneStart<0?8:Math.max(0,x(zoneStart)-dx/2);
  ctx.fillStyle="#376a762d";ctx.fillRect(left,y(active.hi),w-left,y(active.lo)-y(active.hi));
  for(const [value,color] of [[active.hi,"#ff8195"],[active.lo,"#58dba5"]]){ctx.strokeStyle=color;ctx.setLineDash([5,4]);ctx.beginPath();ctx.moveTo(left,y(value));ctx.lineTo(w,y(value));ctx.stroke();}
  ctx.setLineDash([]);
 }
 const marked=new Set(h.recent.map(q=>q.index));
 bars.forEach((b,i)=>{const color=b.c>b.o?"#58dba5":"#ff8195";ctx.strokeStyle=ctx.fillStyle=color;ctx.beginPath();ctx.moveTo(x(i),y(b.h));ctx.lineTo(x(i),y(b.l));ctx.stroke();ctx.fillRect(x(i)-dx*.28,Math.min(y(b.c),y(b.o)),Math.max(2,dx*.56),Math.max(1,Math.abs(y(b.c)-y(b.o))));if(marked.has(b.index)){ctx.fillStyle="#f4cf85";ctx.beginPath();ctx.arc(x(i),Math.max(4,y(b.h)-4),2.5,0,Math.PI*2);ctx.fill();}});
 const position={ABOVE:"Anwo resistance",BELOW:"Anba support",INSIDE:"Anndan zòn nan"};
 el("historyStatus").textContent=active? h.olderCount+" ansyen zòn disponib · Dènye: "+position[active.position]:"Pa gen pè opoze vizib.";
 for(const [i,q] of h.recent.entries()){
  const row=document.createElement("div");row.className="history-row";const title=document.createElement("strong");title.textContent=(q.direction>0?"🔴 🟢":"🟢 🔴")+" · "+(i===0?"Aktif":q.age+" bouji pase");const details=document.createElement("span");details.textContent=position[q.position];const counts=document.createElement("small");counts.textContent=q.up+" fèmti anwo · "+q.down+" anba · "+q.inside+" anndan";row.append(title,details,counts);list.appendChild(row);
 }
}
function draw(s={}){
 current=s;syncCloud(s);drawHistory(s.chartHistory);drawOutcomes(s.outcomes||LivePanel.snapshotOutcomes());const tf=Number(el("tf").value),auto=s.auto||{},frame=auto.frames?.[tf],z=frame?.zone,b=frame?.bar;
 const v=auto.signal||{},active=!!v.active;
 el("connection").textContent=s.connected?s.monitoring?"Konekte · "+s.asset:"API pare":"Pa konekte";
 el("dot").classList.toggle("live",!!(s.connected&&s.monitoring&&s.fresh));
 el("captureNote").textContent=s.note||"Chwazi pè OTC epi konekte.";
 el("start").disabled=acting||!s.connected||s.monitoring;el("stop").disabled=acting||!s.monitoring;el("disconnect").disabled=acting||!s.connected;el("asset").disabled=!!s.monitoring;
 el("tf").disabled=active;el("exp5").disabled=el("exp10").disabled=active;
 el("quote").textContent=s.quote||"—";el("quality").textContent=s.fresh?"API live":s.quoteStatus||"Tann done";
 const visual=s.fresh?s.chartHistory?.active:null;
 el("support").textContent=z?fmt(z.lo):visual?fmt(visual.lo):"—";el("resistance").textContent=z?fmt(z.hi):visual?fmt(visual.hi):"—";
 el("zoneAge").textContent=z?"Bouji "+(z.age+2)+" · "+frame.zones+" zòn · "+(frame.oldCount||0)+" ansyen":visual?"Zòn OHLC API":"Tann de bouji opoze";
 el("warmup").textContent=(s.run||0)+" pri kontini";
 el("ohlc").textContent=b?"O "+fmt(b.open)+" · H "+fmt(b.high)+" · L "+fmt(b.low)+" · C "+fmt(b.close):"O — · H — · L — · C —";
 const candle=el("body"),wick=el("wick");candle.style.visibility=wick.style.visibility=b?"visible":"hidden";
 if(b){const range=b.high-b.low,y=p=>range?14+72*(b.high-p)/range:50;const color=b.close>b.open?"#52dfa3":b.close<b.open?"#ff818e":"#aebed1";candle.style.background=wick.style.background=color;candle.style.top=Math.min(y(b.open),y(b.close))+"%";candle.style.height=Math.max(2,Math.abs(y(b.close)-y(b.open)))+"%";el("candleLabel").textContent=b.samples+" / "+tf+" pri";}else el("candleLabel").textContent="Tann bouji";
 let status=v.status||"READY";if(["BUY","SELL"].includes(status)&&(!s.fresh||!s.monitoring||!v.remaining))status="STALE";
 el("signal").dataset.state=status;el("signal").dataset.evidence=v.evidence||"";el("direction").textContent=status;
 el("signalLabel").textContent=["BUY","SELL"].includes(status)?(v.evidence==="observed"?"PA KONFIME":"RÈG MATCHE"):"REZILTA SCAN";
 el("reason").textContent=v.reason||"WAIT si mouvman fèb oswa pa klè.";
 const matches=v.matches||[];el("matched").textContent="Estrateji: "+(matches.length?matches.map(x=>x.name+(v.status==="WAIT"?(x.dir>0?" ↑":" ↓"):"")).join(" + "):"—");
 for(const item of el("rules").querySelectorAll("[data-rule]")){const m=matches.find(x=>x.key===item.dataset.rule);if(item.dataset.rule==="confirmation")item.textContent=auto.trend?.dir?(auto.trend.dir>0?"Momentum ↑ FÒ":"Momentum ↓ FÒ"):"Momentum";item.classList.toggle("match",!!m&&["BUY","SELL"].includes(status));item.classList.toggle("conflict",!!m&&status==="WAIT");}
 el("entry").textContent="Pri nan moman scan: "+fmt(v.entry);
 el("scan").disabled=acting||!s.connected||!s.monitoring||!s.fresh||active||!!s.outcomes?.pending||!!s.comparison?.pending||!(auto.warmup>=3);
}
async function poll(){if(busy)return;busy=true;try{const s=await send("state");if(s)draw(s);}catch{draw();}finally{busy=false;}}
async function act(type,args){if(acting)return;acting=true;el("message").textContent="";if(current)draw(current);try{const r=await send(type,args);if(!r?.ok)throw Error(r?.error||"Aksyon an pa mache.");}catch(e){el("message").textContent=e.message;}finally{acting=false;await poll();}}
el("start").onclick=()=>{const asset=el("asset").value.trim();if(!asset){el("message").textContent="Chwazi pè OTC a.";return;}act("startMonitor",{asset});};
el("stop").onclick=()=>act("stopMonitor");el("disconnect").onclick=()=>act("stop");
el("scan").onclick=()=>act("scan",{tf:Number(el("tf").value),expiry});
for(const id of ["exp5","exp10"])el(id).onclick=()=>{expiry=Number(el(id).dataset.exp);for(const k of ["exp5","exp10"])el(k).classList.toggle("selected",k===id);configure();};
el("tf").onchange=()=>configure();
// Draw full frames on server push; update signal freshness locally between pushes.
function renderTick(){
 const s=LivePanel.tick();if(!s)return;
 const status=s.auto?.signal?.status;const old=el("direction").textContent;
 if(["BUY","SELL"].includes(old)&&(!["BUY","SELL"].includes(status)||!s.fresh))draw(s);
 else if(["BUY","SELL"].includes(status))drawTiming(s);
}
setInterval(renderTick,150);

function drawOutcomes(o){
 const c=o.counts;el("wins").textContent=c.WIN;el("losses").textContent=c.LOSS;el("ties").textContent=c.TIE;el("voids").textContent=c.VOID;
 el("winRate").textContent=o.rate===null?"—":o.rate.toFixed(1)+"%";
 el("pendingOutcome").textContent=o.pending?"PENDING · "+o.pending.expiry_sec+"s":o.total+" rezilta";
 el("outcomeWarning").textContent=o.warning||"Simile sou pri API, pa rezilta broker.";el("rawCount").textContent=(o.raw_count||0)+" pri anrejistre";
 const rows=el("outcomeRows");rows.replaceChildren();
 for(const r of o.recent){const line=document.createElement("div"),label=document.createElement("strong"),info=document.createElement("span");line.className="outcome-row";label.className=r.result.toLowerCase();label.textContent=r.result;info.textContent=r.asset.replace(/^po\./,"").replace(/_otc$/," OTC")+" · "+r.direction+" · "+r.expiry_sec+"s · "+fmt(r.entry_price)+(r.exit_price===null?" → —":" → "+fmt(r.exit_price))+" · "+r.strategies;line.append(label,info);rows.append(line);}
}
function downloadCSV(path,prefix){const a=document.createElement("a");a.href=path;a.download=prefix+new Date().toISOString().slice(0,10)+".csv";a.click();}
el("exportResults").onclick=()=>downloadCSV("/api/results.csv","POCKET_AI_RESULTS_V12_");
el("exportQuotes").onclick=()=>downloadCSV("/api/quotes.csv","POCKET_AI_QUOTES_V12_");

let soundCtx=null,lastSound=null;
function configure(){act("config",{tf:Number(el("tf").value),expiry,enabled:el("autoMode").checked});}
el("autoMode").onchange=configure;el("reload").onclick=()=>act("reload");
el("exportCompare").onclick=()=>downloadCSV("/api/compare.csv","POCKET_AI_COMPARISON_V12_");
el("sound").onclick=async()=>{try{soundCtx=new (window.AudioContext||window.webkitAudioContext)();await soundCtx.resume();el("sound").textContent="Sound enabled";}catch{el("sound").textContent="Sound unavailable"}};
function syncCloud(s){
 const settings=s.settings;
 if(settings&&!acting){el("tf").value=settings.tf;expiry=settings.expiry;el("autoMode").checked=settings.enabled;for(const id of ["exp5","exp10"])el(id).classList.toggle("selected",Number(el(id).dataset.exp)===expiry);}
 const v=s.auto?.signal,output=s.output;
 const visible=output&&["BUY","SELL"].includes(v?.status)&&s.fresh;
 drawTiming(s);
 if(visible&&lastSound!==output.id&&document.visibilityState==="visible"){lastSound=output.id;if(soundCtx?.state==="running"){
   const t=soundCtx.currentTime,notes=output.direction==="BUY"?[600,900]:[500,300];
   notes.forEach((hz,i)=>{const osc=soundCtx.createOscillator(),g=soundCtx.createGain();const start=t+i*.13;osc.frequency.value=hz;g.gain.setValueAtTime(0,start);g.gain.linearRampToValueAtTime(.12,start+.02);g.gain.exponentialRampToValueAtTime(.001,start+.12);osc.connect(g);g.connect(soundCtx.destination);osc.start(start);osc.stop(start+.13);});
 }}
 const list=el("compareRows");list.replaceChildren();
 for(const x of s.comparison?.groups||[]){const r=document.createElement("div");r.className="compare-row";const n=x.WIN+x.LOSS;r.textContent=x.expiry+"s · +"+x.delay+"s   |   "+x.WIN+" W / "+x.LOSS+" L / "+x.VOID+" V / "+x.TIE+" T   |   "+(n?(100*x.WIN/n).toFixed(1)+"%":"—");list.append(r);}
 if(s.comparison?.warning){const r=document.createElement("p");r.textContent=s.comparison.warning;list.append(r)}
}

function drawTiming(s){
 const v=s.auto?.signal,m=s.latency,visible=s.output&&["BUY","SELL"].includes(v?.status)&&s.fresh;
 el("transport").textContent=(s.transport||"Connecting…")+(s.clockReady?" · Clock synced":" · Syncing clock");
 el("latencyCount").textContent=LivePanel.latencyCount()+" signal deliveries · this device";
 el("timing").textContent=visible&&m?"Signal age: "+Math.max(0,m.ageMs)+" ms · Delivery ≈ "+m.deliveryMs+" ms (±"+m.uncertaintyMs+") · RTT "+m.rttMs+" ms · Server "+m.serverMs+" ms":"Signal age: —"+(s.requestSeconds!=null?" · RTT "+Math.round(s.requestSeconds*1000)+" ms":"");
}
el("filterMode").checked=LivePanel.getFilter();el("filterMode").onchange=()=>LivePanel.setFilter(el("filterMode").checked);
el("exportLatency").onclick=()=>LivePanel.exportLatency();
LivePanel.subscribe(s=>{
 draw(s);
 const list=el("researchRows");list.replaceChildren();
 for(const [name,c] of Object.entries(s.strategy_research||{})){const r=document.createElement("div");r.className="compare-row";const n=c.WIN+c.LOSS;r.textContent=name+" · "+c.WIN+" W / "+c.LOSS+" L / "+c.VOID+" V / "+c.TIE+" T · "+(n?(100*c.WIN/n).toFixed(1)+"%":"—");list.append(r);}
});
