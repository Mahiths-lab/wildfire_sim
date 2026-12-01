// LANDFIRE surface and canopy fuel context for nine sparse sample points.
// Fuel-model loads are PARAMETERS assigned to a Scott & Burgan (2005) class by
// LANDFIRE rules, not measurements at the point. Canopy values are LANDFIRE
// modelled estimates. Neither is the Simulation tab's arbitrary "fuel density %".
import {isCoordinate} from './open-meteo-data.mjs';

export const LANDFIRE_SOURCE=Object.freeze({
 name:'LANDFIRE 2025 (LF 2.5.0) via LANDFIRE ImageServer',version:'LF2025',resolutionM:30,
 url:'https://landfire.gov/fuel',service:'https://lfps.usgs.gov/arcgis/rest/services/Landfire_LF2025',
 note:'Represents mapped conditions at the end of the LANDFIRE update period; recent fires, treatments and growth since then are not included.',
});
export const LANDFIRE_LAYERS=Object.freeze({
 fbfm40:{service:'LF2025_FBFM40_CONUS',scale:1,unit:null,kind:'class',provenance:'rule-assigned fuel-model class'},
 cc:{service:'LF2025_CC_CONUS',scale:1,unit:'%',kind:'canopy',provenance:'modelled estimate'},
 ch:{service:'LF2025_CH_CONUS',scale:0.1,unit:'m',kind:'canopy',provenance:'modelled estimate'},
 cbh:{service:'LF2025_CBH_CONUS',scale:0.1,unit:'m',kind:'canopy',provenance:'modelled estimate'},
 cbd:{service:'LF2025_CBD_CONUS',scale:0.01,unit:'kg/m³',kind:'canopy',provenance:'modelled estimate'},
});
// Scott & Burgan (2005) RMRS-GTR-153: code, 1h, 10h, 100h, live herb, live woody (t/ac), dynamic, SAV 1h/herb/woody (1/ft), depth (ft), dead Mx (%).
// Same table as pipeline/fuel_models.py (transcription from FireBench, Apache-2.0).
const SB40=`GR1,0.1,0,0,0.3,0,dynamic,2200,2000,9999,0.4,15
GR2,0.1,0,0,1,0,dynamic,2000,1800,9999,1,15
GR3,0.1,0.4,0,1.5,0,dynamic,1500,1300,9999,2,30
GR4,0.25,0,0,1.9,0,dynamic,2000,1800,9999,2,15
GR5,0.4,0,0,2.5,0,dynamic,1800,1600,9999,1.5,40
GR6,0.1,0,0,3.4,0,dynamic,2200,2000,9999,1.5,40
GR7,1,0,0,5.4,0,dynamic,2000,1800,9999,3,15
GR8,0.5,1,0,7.3,0,dynamic,1500,1300,9999,4,30
GR9,1,1,0,9,0,dynamic,1800,1600,9999,5,40
GS1,0.2,0,0,0.5,0.65,dynamic,2000,1800,1800,0.9,15
GS2,0.5,0.5,0,0.6,1,dynamic,2000,1800,1800,1.5,15
GS3,0.3,0.25,0,1.45,1.25,dynamic,1800,1600,1600,1.8,40
GS4,1.9,0.3,0.1,3.4,7.1,dynamic,1800,1600,1600,2.1,40
SH1,0.25,0.25,0,0.15,1.3,dynamic,2000,1600,1600,1,15
SH2,1.35,2.4,0.75,0,3.85,static,2000,9999,1600,1,15
SH3,0.45,3,0,0,6.2,static,1600,9999,1400,2.4,40
SH4,0.85,1.15,0.2,0,2.55,static,2000,1800,1600,3,30
SH5,3.6,2.1,0,0,2.9,static,750,9999,1600,6,15
SH6,2.9,1.45,0,0,1.4,static,750,9999,1600,2,30
SH7,3.5,5.3,2.2,0,3.4,static,750,9999,1600,6,15
SH8,2.05,3.4,0.85,0,4.35,static,750,9999,1600,3,40
SH9,4.5,2.45,0,1.55,7,dynamic,750,1800,1500,4.4,40
TU1,0.2,0.9,1.5,0.2,0.9,dynamic,2000,1800,1600,0.6,20
TU2,0.95,1.8,1.25,0,0.2,static,2000,9999,1600,1,30
TU3,1.1,0.15,0.25,0.65,1.1,dynamic,1800,1600,1400,1.3,30
TU4,4.5,0,0,0,2,static,2300,9999,2000,0.5,12
TU5,4,4,3,0,3,static,1500,9999,750,1,25
TL1,1,2.2,3.6,0,0,static,2000,9999,9999,0.2,30
TL2,1.4,2.3,2.2,0,0,static,2000,9999,9999,0.2,25
TL3,0.5,2.2,2.8,0,0,static,2000,9999,9999,0.3,20
TL4,0.5,1.5,4.2,0,0,static,2000,9999,9999,0.4,25
TL5,1.15,2.5,4.4,0,0,static,2000,9999,1600,0.6,25
TL6,2.4,1.2,1.2,0,0,static,2000,9999,9999,0.3,25
TL7,0.3,1.4,8.1,0,0,static,2000,9999,9999,0.4,25
TL8,5.8,1.4,1.1,0,0,static,1800,9999,9999,0.3,35
TL9,6.65,3.3,4.15,0,0,static,1800,9999,1600,0.6,35
SB1,1.5,3,11,0,0,static,2000,9999,9999,1,25
SB2,4.5,4.25,4,0,0,static,2000,9999,9999,1,25
SB3,5.5,2.75,3,0,0,static,2000,9999,9999,1.2,25
SB4,5.25,3.5,5.25,0,0,static,2000,9999,9999,2.7,25`;
export const TON_ACRE_TO_KG_M2=907.18474/4046.8564224;
const GROUP_BASE={GR:100,GS:120,SH:140,TU:160,TL:180,SB:200};
export const FUEL_GROUPS=Object.freeze({GR:'Grass',GS:'Grass–shrub',SH:'Shrub',TU:'Timber understory',TL:'Timber litter',SB:'Slash / blowdown',NB:'Non-burnable'});
export const NONBURNABLE=Object.freeze({91:'NB1 urban / developed',92:'NB2 snow / ice',93:'NB3 agriculture',98:'NB8 open water',99:'NB9 bare ground'});
export const FUEL_MODELS=Object.freeze(Object.fromEntries(SB40.split('\n').map(line=>{
 const c=line.split(','),kg=v=>Number(v)*TON_ACRE_TO_KG_M2,[l1,l10,l100,lh,lw]=c.slice(1,6).map(kg);
 return [GROUP_BASE[c[0].slice(0,2)]+Number(c[0].slice(2)),Object.freeze({name:c[0],group:c[0].slice(0,2),dynamic:c[6]==='dynamic',load1hKgM2:l1,load10hKgM2:l10,load100hKgM2:l100,liveHerbKgM2:lh,liveWoodyKgM2:lw,deadKgM2:l1+l10+l100,liveKgM2:lh+lw,totalKgM2:l1+l10+l100+lh+lw,depthM:Number(c[10])*0.3048,deadExtinctionMoisturePct:Number(c[11])})];
})));
export function describeFuelModel(code){
 if(NONBURNABLE[code])return {code,name:NONBURNABLE[code].split(' ')[0],label:NONBURNABLE[code],group:'NB',burnable:false};
 const m=FUEL_MODELS[code];if(!m)return {code:code??null,name:null,label:'Unavailable',group:null,burnable:null};
 return {code,...m,label:`${m.name} · ${FUEL_GROUPS[m.group]}`,burnable:true};
}
function parseSample(sample,coordinates,count){
 const id=sample?.locationId;
 if(!Number.isInteger(id)||id<0||id>=count)throw new Error('Mismatched LANDFIRE samples.');
 if(sample.resolution!==30)throw new Error('Unexpected LANDFIRE resolution.');
 const p=coordinates[id];if(!Number.isFinite(sample.location?.x)||Math.abs(sample.location.x-p.lon)>1e-5||Math.abs(sample.location.y-p.lat)>1e-5)throw new Error('Unexpected LANDFIRE coordinates.');
 const v=typeof sample.value==='number'?sample.value:typeof sample.value==='string'&&/^-?\d{1,5}$/.test(sample.value)?Number(sample.value):null;
 return [id,Number.isInteger(v)&&v>=0?v:null];
}
// raw: {fbfm40:{samples:[...]}, cc:{...}, ...} as returned by getSamples per layer
export function normalizeLandfire(raw,coordinates,now=Date.now()){
 if(!Array.isArray(coordinates)||coordinates.length!==9||!coordinates.every(isCoordinate))throw new Error('Nine sample coordinates are required.');
 const values={};
 for(const [layer,def] of Object.entries(LANDFIRE_LAYERS)){
  const samples=raw?.[layer]?.samples;if(!Array.isArray(samples)||samples.length>9)throw new Error(`Invalid LANDFIRE ${layer} response.`);
  const found=new Map();for(const s of samples){const [id,v]=parseSample(s,coordinates,9);if(found.has(id))throw new Error('Duplicate LANDFIRE sample.');found.set(id,v);}
  values[layer]=coordinates.map((_,i)=>found.get(i)??null);
 }
 const canopy=(layer,i)=>{const v=values[layer][i],d=LANDFIRE_LAYERS[layer];if(v==null)return null;const scaled=v*d.scale;return Number(scaled.toFixed(d.scale<1?2:0));};
 const samples=coordinates.map((c,i)=>{
  const fuel=describeFuelModel(values.fbfm40[i]);
  // CBD/CBH are only meaningful where canopy is mapped; LANDFIRE uses 0 for non-forest
  return {coordinates:c,fuelModel:fuel,canopyCoverPct:canopy('cc',i),canopyHeightM:canopy('ch',i),canopyBaseHeightM:canopy('cbh',i),canopyBulkDensityKgM3:canopy('cbd',i)};
 });
 const burnable=samples.filter(s=>s.fuelModel.burnable),groups={};
 for(const s of samples){const g=s.fuelModel.group||'Unavailable';groups[g]=(groups[g]||0)+1;}
 const mean=f=>burnable.length?burnable.reduce((n,s)=>n+f(s.fuelModel),0)/burnable.length:null;
 return {schema:'wildfire-landfire-fuels/v1',source:LANDFIRE_SOURCE,retrievedAt:now,expiresAt:now+86400000,samples,
  groups:Object.entries(groups).map(([group,count])=>({group,label:FUEL_GROUPS[group]||'Unavailable',count})),
  burnableSamples:burnable.length,
  meanAssignedLoadKgM2:burnable.length?{dead:mean(m=>m.deadKgM2),live:mean(m=>m.liveKgM2),total:mean(m=>m.totalKgM2),oneHour:mean(m=>m.load1hKgM2)}:null,
  interpretation:'Loads are Scott & Burgan parameters for the mapped fuel-model class (kg/m², dry mass), assigned by LANDFIRE rules — not field measurements. Canopy cover, height, base height and bulk density are LANDFIRE modelled estimates. None of these is the Simulation tab’s fuel-density percentage, which remains an uncalibrated user control.'};
}
