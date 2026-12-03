export const GRID = 401;
export const DOMAIN_METERS = 10000;
export const CELL_METERS = DOMAIN_METERS / GRID;
export const MAX_MINUTES = 180;
// Selectable run lengths (minutes). Forecast weather beyond its last hour is held constant.
export const DURATION_OPTIONS = [180,360,720,1440,2880];
export const compass = (degrees) => ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'][Math.round(((degrees % 360) + 360) % 360 / 22.5) % 16];
export const angleDifference = (a,b) => ((b-a+540)%360)-180;
export function windVector(fromDegrees) {
  const rad = (fromDegrees + 180) * Math.PI / 180;
  return { x: Math.sin(rad), y: -Math.cos(rad) };
}
export function sampleWeather(weather, minutes) {
  const target = weather.anchorEpoch + minutes * 60;
  const samples = [{...weather.current, epoch:weather.anchorEpoch}, ...weather.hours.filter(h=>h.epoch>weather.anchorEpoch)];
  let a=samples[0];
  for (let i=1;i<samples.length;i++) {
    const b=samples[i];
    if(target<=b.epoch) {
      const f=Math.max(0,Math.min(1,(target-a.epoch)/(b.epoch-a.epoch)));
      return {...a,windKph:a.windKph+(b.windKph-a.windKph)*f,windDegree:(a.windDegree+angleDifference(a.windDegree,b.windDegree)*f+360)%360,humidity:a.humidity+(b.humidity-a.humidity)*f,tempC:a.tempC+(b.tempC-a.tempC)*f};
    }
    a=b;
  }
  return a;
}
export function analyzeWind(weather) {
  const points=[weather.current,...weather.hours.slice(0,12)];
  let sx=0,sy=0,maxShift=0;
  points.forEach((p,i)=>{ const r=p.windDegree*Math.PI/180;sx+=Math.sin(r);sy+=Math.cos(r);if(i)maxShift=Math.max(maxShift,Math.abs(angleDifference(points[i-1].windDegree,p.windDegree))); });
  const persistence=Math.hypot(sx,sy)/points.length;
  const gustRatio=weather.current.gustKph / Math.max(1,weather.current.windKph);
  const changing=maxShift>=45 || persistence<0.75;
  const label=changing?'Shifting wind direction':gustRatio>=1.5?'Gusty '+compass(weather.current.windDegree)+' flow':'Steady '+compass(weather.current.windDegree)+' flow';
  return {label,persistence,maxShift,gustRatio,changing,meanDegree:(Math.atan2(sx,sy)*180/Math.PI+360)%360,forecastAvailable:weather.hours.length>0};
}

class MinHeap {
  items=[];
  push(value) { const a=this.items;a.push(value);let i=a.length-1;while(i>0){const p=(i-1)>>1;if(a[p][0]<=value[0])break;a[i]=a[p];i=p;}a[i]=value; }
  pop(){const a=this.items;if(!a.length)return null;const root=a[0],last=a.pop();if(a.length){let i=0;while(i*2+1<a.length){let c=i*2+1;if(c+1<a.length && a[c+1][0]<a[c][0])c++;if(a[c][0]>=last[0])break;a[i]=a[c];i=c;}a[i]=last;}return root;}
}

// Illustrative travel-time model, not Rothermel/FARSITE and not calibrated to the archive.
export function buildArrivalTimes(weather, density, moisture, ignition, prediction=null, terrain=null,materialFactor=1,burnable=null,spatialFuel=null,maxMinutes=MAX_MINUTES) {
  if(!Number.isFinite(maxMinutes)||maxMinutes<=0||maxMinutes>2880)throw new Error('Invalid run length.');
  if(!Number.isFinite(materialFactor)||materialFactor<0||materialFactor>2)throw new Error('Invalid ML material modifier.');
  if(burnable&&(!(burnable instanceof Uint8Array)||burnable.length!==GRID*GRID||burnable.some(value=>value>1)))throw new Error('Invalid burn-barrier mask.');
  const times=new Float32Array(GRID*GRID);times.fill(Infinity);
  const cellX=(terrain?.widthMeters||DOMAIN_METERS)/GRID,cellY=(terrain?.heightMeters||DOMAIN_METERS)/GRID;
  const elevations=terrain?.elevations?.length===GRID*GRID?terrain.elevations:null;
  const startX=Math.min(GRID-1,Math.max(0,Math.floor(ignition.x*GRID)));
  const startY=Math.min(GRID-1,Math.max(0,Math.floor(ignition.y*GRID)));
  const start=startY*GRID+startX;if(burnable&&!burnable[start])return times;times[start]=0;
  if(density<=0 || moisture>=100)return times;
  // Solve in float64 and settle each cell once: comparing new candidates against
  // float32-rounded times let near-equal duplicates cascade (millions of pops).
  const best=new Float64Array(GRID*GRID).fill(Infinity),settled=new Uint8Array(GRID*GRID);best[start]=0;
  const heap=new MinHeap();heap.push([0,start]);
  // 16-neighbour stencil: the 8 adjacent cells plus 8 "knight" moves. With only
  // 8 directions every fire is forced into an octagon (up to ~8% distance error
  // between grid angles); the extra moves cut that to under ~3%, so long runs
  // keep a natural, wind-shaped outline instead of straight diagonal facets.
  const directions=[[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[-1,1],[1,-1],[1,1],[1,2],[2,1],[2,-1],[1,-2],[-1,-2],[-2,-1],[-2,1],[-1,2]];
  const referenceDry=humidity=>Math.max(0.04,(1-moisture/100)**2)*(0.45+0.55*(1-humidity/100));
  // Relative spread factor of one cell against the scenario baseline. The neural
  // fuel index drives depletion/residence only: its relative ROS output already
  // encodes how fast each class carries fire, so it must not be multiplied in twice.
  const cellFactor=(index,minute,humidity)=>{
   const cell=spatialFuel?.getCell(index,weather,minute,density,moisture);
   if(!cell)return 1;if(!cell.initialDensity)return 0;
   const dry=Math.max(0.04,(1-cell.moisture/100)**2)*(0.45+0.55*(1-humidity/100));
   return cell.spread*dry/Math.max(.001,referenceDry(humidity));
  };
  while(heap.items.length) {
    const [minute,index]=heap.pop();
    if(settled[index]||minute>maxMinutes)continue;settled[index]=1;
    const x=index%GRID,y=Math.floor(index/GRID),wind=sampleWeather(weather,minute);
    const predicted=prediction?.steps.find(s=>s.minute>=minute)||prediction?.steps.at(-1);
    const vector=windVector(predicted?(predicted.bearingDeg+180)%360:wind.windDegree);
    const base=(10+Math.max(0,wind.tempC-10)*0.18)*(density/65)*referenceDry(wind.humidity);
    // An ignition in a cell without carrying fuel still lets its neighbors burn.
    const sourceFactor=cellFactor(index,minute,wind.humidity)||Infinity;
    for(const [dx,dy] of directions) {
      const nx=x+dx,ny=y+dy;
      if(nx<0||ny<0||nx>=GRID||ny>=GRID||settled[ny*GRID+nx])continue;
      const distance=Math.hypot(dx*cellX,dy*cellY),alignment=(dx*cellX*vector.x+dy*cellY*vector.y)/distance,next=ny*GRID+nx;
      const knight=Math.abs(dx)+Math.abs(dy)===3;
      // Cells a move passes through: the two corner cells of a diagonal step, or the
      // two cells a knight move crosses. A barrier in either blocks the move.
      const midA=knight?(y+(Math.abs(dy)===2?dy/2:0))*GRID+x+(Math.abs(dx)===2?dx/2:0):y*GRID+nx;
      const midB=knight?(y+(Math.abs(dy)===2?dy/2:dy))*GRID+x+(Math.abs(dx)===2?dx/2:dx):ny*GRID+x;
      if(burnable&&(!burnable[next]||((knight||(dx&&dy))&&(!burnable[midA]||!burnable[midB]))))continue;
      // A bounded exploratory slope adjustment; not a calibrated fire-behavior law.
      const slope=elevations?(elevations[next]-elevations[index])/distance:0;
      const slopeFactor=Math.exp(Math.max(Math.log(.5),Math.min(Math.log(2),3*slope)));
      const directional=(predicted?predicted.headRate*Math.exp(1.35*(alignment-1)):base*Math.exp(Math.min(1.7,wind.windKph/26)*alignment))*slopeFactor*materialFactor;
      const targetFactor=cellFactor(next,minute,wind.humidity);
      if(directional===0||targetFactor===0)continue;
      const rate=factor=>Math.max(0.01,directional*factor);
      let travel;
      if(knight){
       // A knight move crosses the two cells between source and target, so their
       // fuel counts too: a quarter of the path in each of the four cells.
       const factorA=cellFactor(midA,minute,wind.humidity),factorB=cellFactor(midB,minute,wind.humidity);
       if(factorA===0||factorB===0)continue;
       travel=distance/4*(1/rate(sourceFactor)+1/rate(factorA)+1/rate(factorB)+1/rate(targetFactor));
      }else{
       // Center-to-center travel crosses half of each cell, so an edge between
       // different fuels uses both cells' rates (urban↔forest in either direction).
       travel=distance/2/rate(sourceFactor)+distance/2/rate(targetFactor);
      }
      const arrival=minute+travel;
      if(!settled[next]&&arrival<best[next]&&arrival<=maxMinutes){best[next]=arrival;heap.push([arrival,next]);}
    }
  }
  times.set(best);
  return times;
}

export function summarizeFire(arrivals, minute, terrain=null) {
  let affected=0,active=0,edge=false,maxDistance=0;const origin=arrivals.findIndex(t=>t===0),ox=origin%GRID,oy=Math.floor(origin/GRID);
  for(let i=0;i<arrivals.length;i++)if(arrivals[i]<=minute){affected++;if(minute-arrivals[i]<18)active++;const x=i%GRID,y=Math.floor(i/GRID);if(x===0||y===0||x===GRID-1||y===GRID-1)edge=true;}
  const cellX=(terrain?.widthMeters||DOMAIN_METERS)/GRID,cellY=(terrain?.heightMeters||DOMAIN_METERS)/GRID;
  if(origin>=0)for(let i=0;i<arrivals.length;i++)if(arrivals[i]<=minute)maxDistance=Math.max(maxDistance,Math.hypot((i%GRID-ox)*cellX,(Math.floor(i/GRID)-oy)*cellY));
  const cellArea=cellX*cellY;
  return { hectares:affected*cellArea/10000, active, edge,meanAdvance:minute>0?maxDistance/minute:0 };
}

export function makeDemoWeather(name='Davis',region='California') {
  const anchorEpoch=1800000000;
  const current={windKph:24,windDegree:45,gustKph:34,humidity:28,tempC:29,precipMm:0,updatedEpoch:anchorEpoch};
  const speeds=[25,26,28,30,32,33,34,32,30,28,26,24];
  return {mode:'demo',location:{name,region,country:'United States of America',lat:38.5449,lon:-121.7405,tz:'America/Los_Angeles'},current,hours:speeds.map((windKph,i)=>({...current,windKph,windDegree:45+i*3,gustKph:windKph*1.4,epoch:anchorEpoch+(i+1)*3600,label:`+${i+1}h`})),anchorEpoch,fetchedAt:null,forecastUnavailable:false};
}
