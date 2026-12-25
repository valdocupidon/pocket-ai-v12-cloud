const fs=require('fs'),vm=require('vm'),readline=require('readline');
const ctx=vm.createContext({console});
for(const file of ['power_paper','dynamic_sr','auto_scan','chart_history'])vm.runInContext(fs.readFileSync(__dirname+'/web/'+file+'.js','utf8'),ctx);
const logic=fs.readFileSync(__dirname+'/history_source.js','utf8');
const methods=logic.slice(logic.indexOf(' function reset()'),logic.indexOf(' function tf()'));
vm.runInContext(`
const auto=AutoScan.create();let lastSeq=0,lastSec=null,lastAt=null,lastPrice=null,run=0,history=[],liveMinute=null,closedShort={5:[],10:[]},building={5:null,10:null},tf=60;
${methods}
function state(now){return {run,lastAt,quote:lastPrice,auto:auto.view(now),chartHistory:historical(tf)}}
function invoke(d){
 if(d.op==='reset'){reset();return {ok:true}}
 if(d.op==='history'){mergeHistory(d.history);return {ok:true}}
 if(d.op==='scan'){tf=d.tf;return auto.request(tf,d.expiry,d.now,historical(tf))}
 if(d.op==='stop'){auto.stop(d.reason);run=0;lastSec=null;closedShort={5:[],10:[]};building={5:null,10:null};return {ok:true}}
 if(d.op==='quote'){
  const b=d.quote,age=d.now-b.at,t=Math.floor(b.at);
  if(b.seq>lastSeq){lastSeq=b.seq;if(age<=2&&age>=-.5&&(lastSec===null||t>lastSec)){
   if(lastSec!==null&&t!==lastSec+1){auto.stop('Missing second · no gap filled.');closedShort={5:[],10:[]};building={5:null,10:null};run=0;}
   liveMinute=b;lastSec=t;lastAt=b.at;lastPrice=b.close;run++;
   shortBar(5,t,b.close);shortBar(10,t,b.close);auto.add(t,b.close,historical(tf));
  }}
 }
 if(d.op==='state'&&d.tf)tf=d.tf;
 return state(d.now);
}
`,ctx);
readline.createInterface({input:process.stdin}).on('line',line=>{try{ctx.input=JSON.parse(line);const out=vm.runInContext('invoke(input)',ctx);process.stdout.write(JSON.stringify(out)+'\n');}catch(e){process.stdout.write(JSON.stringify({error:'Scanner engine error'})+'\n')}});
