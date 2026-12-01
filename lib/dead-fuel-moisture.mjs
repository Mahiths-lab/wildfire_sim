// Modelled dead fuel moisture (1-h and 10-h timelag classes) from hourly weather.
// Equilibrium moisture content: Simard (1968), as used by NFDRS. Timelag
// relaxation m(t+dt) = EMC + (m - EMC)·exp(-dt/τ), τ = 1 h or 10 h, with a
// simple rain-wetting term. Same equations as pipeline/fuel_state.py.
// These are MODELLED ESTIMATES from Open-Meteo model weather, not measurements.
// Percent of dry mass; values are never clipped to 100.
export const TIMELAG_HOURS=Object.freeze({oneHour:1,tenHour:10});
export const MIN_SPINUP_HOURS=Object.freeze({oneHour:3,tenHour:24});

export function emcSimard(tempC,rhPercent){
 if(!Number.isFinite(tempC)||!Number.isFinite(rhPercent))return null;
 const t=tempC*9/5+32,h=Math.max(0,Math.min(100,rhPercent));
 const v=h<10?0.03229+0.281073*h-0.000578*t*h:h<50?2.22749+0.160107*h-0.01478*t:21.0606+0.005565*h*h-0.00035*h*t-0.483199*h;
 return Math.max(0,v);
}
export function stepTimelag(m,emc,tauHours,dtHours=1,precipMm=0,wetCapPct=35){
 let next=emc+(m-emc)*Math.exp(-dtHours/tauHours);
 if(precipMm>0.5){const frac=Math.min(1,precipMm/25)*(1-Math.exp(-dtHours/tauHours));next+=(wetCapPct-next)*frac;}
 return Math.max(0,next);
}
// hourly: [{timestamp, values:{temperature_2m, relative_humidity_2m, precipitation}}] in time order.
export function deadFuelMoistureSeries(hourly){
 if(!Array.isArray(hourly)||!hourly.length)return [];
 const out=[];let m1=null,m10=null,spin=0,lastT=null;
 for(const r of hourly){
  const v=r?.values||{},emc=emcSimard(v.temperature_2m,v.relative_humidity_2m);
  const gap=lastT!=null&&r.timestamp-lastT!==3600;
  if(emc==null||gap){m1=m10=null;spin=0;}           // missing weather breaks the state; restart
  if(emc!=null){
   const p=Number.isFinite(v.precipitation)?v.precipitation:0;
   if(m1==null){m1=emc;m10=emc;spin=0;}else{m1=stepTimelag(m1,emc,1,1,p);m10=stepTimelag(m10,emc,10,1,p);spin++;}
  }
  out.push({timestamp:r.timestamp,emcPct:emc,oneHourPct:m1!=null&&spin>=MIN_SPINUP_HOURS.oneHour?m1:null,tenHourPct:m10!=null&&spin>=MIN_SPINUP_HOURS.tenHour?m10:null,spinupHours:spin});
  lastT=r.timestamp;
 }
 return out;
}
export function deadFuelMoistureAt(location,timestamp=null){
 if(!location?.hourly?.length)return null;
 const series=deadFuelMoistureSeries(location.hourly),target=timestamp??location.current?.timestamp;
 // current is quarter-hourly; use the latest full hour at or before it
 const row=[...series].reverse().find(r=>r.timestamp<=target);
 if(!row)return null;
 return {...row,kind:row.timestamp>Date.now()/1000?'forecast-driven estimate':'model-weather-driven estimate',
  method:'Simard (1968) EMC with 1-h and 10-h timelag relaxation, hourly Open-Meteo temperature, humidity and precipitation',
  caveat:'Modelled from model weather, not measured. 100-h and 1000-h classes need weeks of history and are not estimated here. Live fuel moisture is unknown.'};
}
