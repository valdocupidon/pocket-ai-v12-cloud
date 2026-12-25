"use strict";
// Chart geometry only. Positive vertical coordinates are higher prices on
// screen. No exact OHLC, timestamps, trade outcomes, or price-scale guesses.
const ChartHistory=(()=>{
 const valid=c=>c&&["x","o","c","h","l","w"].every(k=>Number.isFinite(c[k]))&&c.w>0&&c.h>=Math.max(c.o,c.c)&&c.l<=Math.min(c.o,c.c)&&c.h>c.l;
 const median=a=>{const s=[...a].sort((x,y)=>x-y);return s[Math.floor(s.length/2)];};
 const sign=c=>Math.sign(c.c-c.o);
 // Compare the last 3 fully closed candles with earlier non-overlapping
 // 3-candle sequences plus their already closed follow-up candle.
 // Pixel-normalized descriptors only; counts are NOT a trading win rate.
 function repeatingPattern(closed){
  const length=3,targetStart=closed.length-length;
  if(targetStart<12)return {matches:0,up:0,down:0,flat:0,dir:0};
  function describe(bars){
   const scale=median(bars.map(b=>b.h-b.l)),base=bars[0].o;
   if(scale<4||bars.some(b=>b.h-b.l<3))return null;
   return bars.map(b=>{const r=b.h-b.l;return {dir:sign(b),body:Math.abs(b.c-b.o)/r,upper:(b.h-Math.max(b.c,b.o))/r,lower:(Math.min(b.c,b.o)-b.l)/r,range:r/scale,close:(b.c-base)/scale};});
  }
  const target=describe(closed.slice(targetStart));
  if(!target)return {matches:0,up:0,down:0,flat:0,dir:0};
  const candidates=[];
  for(let i=0;i+length<targetStart;i++){
   const d=describe(closed.slice(i,i+length));if(!d)continue;
   let distance=0,valid=true;
   for(let j=0;j<length;j++){
    const a=target[j],b=d[j];
    const shape=Math.abs(a.body-b.body)+Math.abs(a.upper-b.upper)+Math.abs(a.lower-b.lower);
    const range=Math.abs(a.range-b.range),close=Math.abs(a.close-b.close);
    if(a.dir!==b.dir||shape>.45||range>.5||close>.5){valid=false;break;}
    distance+=shape+range+close;
   }
   if(valid&&distance/length<=.65)candidates.push({i,distance});
  }
  // Select the closest shape matches without overlapping pattern/outcome
  // windows. Selection uses shape only, never the outcome direction.
  candidates.sort((a,b)=>a.distance-b.distance||b.i-a.i);
  const chosen=[];let up=0,down=0,flat=0;
  for(const {i} of candidates){
   if(chosen.some(j=>Math.abs(i-j)<=length))continue;
   chosen.push(i);
   const change=closed[i+length].c-closed[i+length-1].c;
   if(change>=2)up++;else if(change<=-2)down++;else flat++;
  }
  const count=chosen.length,decisive=up+down;
  const dir=decisive>=3&&Math.max(up,down)/count>=.75?Math.sign(up-down):0;
  return {matches:count,up,down,flat,dir};
 }
 function analyze(candles){
  if(!Array.isArray(candles)||candles.length<8||!candles.every(valid))return null;
  const gaps=candles.slice(1).map((c,i)=>c.x-candles[i].x),spacing=median(gaps);
  if(spacing<3||gaps.some(g=>g<=0||Math.abs(g-spacing)>Math.max(2,.25*spacing)))return null;
  // Rightmost identified candle is possibly live: never form a zone with it.
  const closed=candles.slice(0,-1),live=candles.at(-1),zones=[];
  for(let i=1;i<closed.length;i++){
   const a=closed[i-1],b=closed[i];if(sign(a)*sign(b)!==-1)continue;
   const lo=Math.min(a.l,b.l),hi=Math.max(a.h,b.h),later=closed.slice(i+1);
   const position=live.c>hi?"ABOVE":live.c<lo?"BELOW":"INSIDE";
   let up=0,down=0,inside=0;
   for(const c of later){if(c.c>hi)up++;else if(c.c<lo)down++;else inside++;}
   zones.push({lo,hi,direction:sign(b),index:i,age:closed.length-1-i,position,up,down,inside});
  }
  // Older zones remain eligible even after a newer opposite pair appears.
  // Only same-frame relative geometry is compared, never fabricated prices.
  const older=zones.filter(z=>z.age>=1);
  const prior=closed.at(-1),reactions=[];
  for(const z of zones){
   const span=z.hi-z.lo;if(span<6)continue;
   const margin=Math.max(2,.08*span),body=Math.abs(live.c-live.o);
   if(body<3)continue;
   const bull=live.c>live.o,bear=live.c<live.o;
   const breakoutUp=bull&&prior.c<=z.hi&&live.o<=z.hi+margin&&live.c>=z.hi+margin;
   const breakoutDown=bear&&prior.c>=z.lo&&live.o>=z.lo-margin&&live.c<=z.lo-margin;
   const rejectUp=bull&&live.l<=z.lo+margin&&live.l>=z.lo-2*margin&&live.o>=z.lo-margin&&live.c>=z.lo+2*margin&&prior.c>=z.lo-margin;
   const rejectDown=bear&&live.h>=z.hi-margin&&live.h<=z.hi+2*margin&&live.o<=z.hi+margin&&live.c<=z.hi-2*margin&&prior.c<=z.hi+margin;
   for(const [key,dir,level] of [["breakout",breakoutUp?1:0,z.hi],["breakout",breakoutDown?-1:0,z.lo],["rejection",rejectUp?1:0,z.lo],["rejection",rejectDown?-1:0,z.hi]]){
    // Only reactions near the revisited level, not a move already far away.
    if(dir&&Math.abs(live.c-level)<=4*margin)reactions.push({key,dir,age:z.age,index:z.index,distance:Math.abs(live.c-level)});
   }
  }
  const latest=zones.at(-1);
  if(latest){
   const span=latest.hi-latest.lo,margin=Math.max(2,.08*span);
   const body=live.c-live.o,range=live.h-live.l,dir=sign(live);
   if(span>=6&&Math.abs(body)>=3&&range>0&&Math.abs(body)/range>=.6&&dir===latest.direction&&
      live.c>=latest.lo-margin&&live.c<=latest.hi+margin&&live.o>=latest.lo-margin&&live.o<=latest.hi+margin){
    reactions.push({key:"confirmation",dir,age:latest.age,index:latest.index,distance:Math.min(Math.abs(live.c-latest.lo),Math.abs(live.c-latest.hi))});
   }
  }
  reactions.sort((a,b)=>a.distance-b.distance||a.age-b.age);
  const offset=Math.max(0,candles.length-32);
  return {closed:closed.length,count:zones.length,olderCount:older.length,reactions,repeat:repeatingPattern(closed),active:zones.at(-1)||null,recent:zones.slice(-5).reverse(),bars:candles.slice(offset).map((c,i)=>({o:c.o,c:c.c,h:c.h,l:c.l,index:i+offset})),liveIndex:candles.length-1};
 }
 return {analyze,repeatingPattern};
})();
if(typeof module!=="undefined")module.exports=ChartHistory;
