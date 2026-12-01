import {isCoordinate,weatherIsStale,weatherRecordAt} from './open-meteo-data.mjs';

export const LAND_COVER_SOURCE=Object.freeze({name:'USGS Annual NLCD via Esri Living Atlas',year:2025,resolutionM:30,version:'Annual NLCD Collection 1.2: 2025',url:'https://www.usgs.gov/centers/eros/science/annual-national-land-cover-database'});
export const LAND_COVER_CLASSES=Object.freeze({
 11:['Open water','limited_vegetation'],12:['Perennial ice / snow','limited_vegetation'],
 21:['Developed, open space','mixed_developed'],22:['Developed, low intensity','mixed_developed'],23:['Developed, medium intensity','mixed_developed'],24:['Developed, high intensity','mixed_developed'],
 31:['Barren land','limited_vegetation'],41:['Deciduous forest','potential_vegetation'],42:['Evergreen forest','potential_vegetation'],43:['Mixed forest','potential_vegetation'],
 52:['Shrub / scrub','potential_vegetation'],71:['Grassland / herbaceous','potential_vegetation'],81:['Pasture / hay','potential_vegetation'],82:['Cultivated crops','potential_vegetation'],90:['Woody wetlands','potential_vegetation'],95:['Emergent herbaceous wetlands','potential_vegetation'],
});
export function makeFuelSamples(center,widthKm=1){
 if(!isCoordinate(center)||![1,2,5].includes(widthKm))throw new Error('Choose valid coordinates and a 1, 2 or 5 km sample window.');
 const points=[];
 for(const y of [-.5,0,.5])for(const x of [-.5,0,.5]){
  const lat=center.lat+y*widthKm/111.32,lon=((center.lon+x*widthKm/(111.32*Math.cos(center.lat*Math.PI/180))+540)%360)-180;
  const point={lat:Number(lat.toFixed(6)),lon:Number(lon.toFixed(6))};
  if(!isCoordinate(point))throw new Error('Sample window crosses the supported latitude range.');
  points.push(point);
 }
 return points;
}
export function normalizeLandCover(raw,coordinates,now=Date.now()){
 if(raw?.error||!Array.isArray(raw?.samples)||raw.samples.length>coordinates.length)throw new Error('Invalid land-cover provider response.');
 const found=new Map();
 for(const sample of raw.samples){
  const id=sample.locationId;
  if(!Number.isInteger(id)||id<0||id>=coordinates.length||found.has(id))throw new Error('Mismatched land-cover samples.');
  if(sample.attributes?.Year!==LAND_COVER_SOURCE.year||sample.attributes?.Version!==LAND_COVER_SOURCE.version)throw new Error('Unexpected land-cover year or version.');
  if(!Number.isFinite(sample.resolution)||sample.resolution!==30)throw new Error('Unexpected land-cover resolution.');
  if(Math.abs(sample.location?.x-coordinates[id].lon)>1e-5||Math.abs(sample.location?.y-coordinates[id].lat)>1e-5||!Number.isFinite(sample.location?.x)||!Number.isFinite(sample.location?.y))throw new Error('Unexpected land-cover coordinates.');
  const value=typeof sample.value==='number'?sample.value:typeof sample.value==='string'&&/^\d{1,3}$/.test(sample.value)?Number(sample.value):null;
  found.set(id,Number.isInteger(value)&&LAND_COVER_CLASSES[value]?value:null);
 }
 return {schema:'wildfire-land-cover/v1',source:LAND_COVER_SOURCE,retrievedAt:now,expiresAt:now+86400000,samples:coordinates.map((coordinates,index)=>{const code=found.get(index)??null;return {coordinates,code,label:code?LAND_COVER_CLASSES[code][0]:'Unavailable',fuelEvidence:code?LAND_COVER_CLASSES[code][1]:'unknown'};}),note:'Nine sparse point samples, not area percentages or a complete fuel map. Land cover is historical, not current fuel moisture or building composition.'};
}
export function assessAreaFuelWeather(landCover,weather,timestamp=null,now=Date.now()){
 if(!landCover?.samples?.length)return null;
 const center=landCover.samples[4]?.coordinates,weatherPoint=weather?.locations?.[0]?.requested;
 const aligned=center&&weatherPoint&&Math.abs(center.lat-weatherPoint.lat)<1e-5&&Math.abs(center.lon-weatherPoint.lon)<1e-5;
 const weatherStale=weatherIsStale(weather,now),record=aligned&&!weatherStale?weatherRecordAt(weather.locations[0],timestamp):null;
 const landCoverStale=now>landCover.expiresAt;
 const counts=Object.entries(landCover.samples.reduce((all,p)=>({...all,[p.label]:(all[p.label]||0)+1}),{})).map(([label,count])=>({label,count}));
 const vegetated=landCover.samples.filter(p=>p.fuelEvidence==='potential_vegetation').length,developed=landCover.samples.filter(p=>p.fuelEvidence==='mixed_developed').length,missing=landCover.samples.filter(p=>p.code==null).length;
 const materialSummary=landCoverStale?'Refresh land-cover context':vegetated?`Vegetation fuels indicated at ${vegetated} of ${landCover.samples.length} sample points`:developed?'Developed cover: vegetation and structure materials vary':missing===landCover.samples.length?'Land-cover data unavailable here':'Limited vegetation in sampled land-cover classes';
 return {schema:'wildfire-fuel-context/v1',center,assessmentAt:new Date(now).toISOString(),landCover:{source:landCover.source,stale:landCoverStale,counts,vegetatedSampleCount:vegetated,developedSampleCount:developed,missingSampleCount:missing,totalSamples:landCover.samples.length},materialSummary,
  weather:record?{source:'Open-Meteo',model:weather.model,kind:record.kind,validAt:record.validAt,values:{temperatureC:record.values.temperature_2m,relativeHumidityPercent:record.values.relative_humidity_2m,vapourPressureDeficitKpa:record.values.vapour_pressure_deficit,windKph:record.values.wind_speed_10m,gustKph:record.values.wind_gusts_10m,precipitationMm:record.values.precipitation},soilMoisture: Object.fromEntries(Object.entries(record.values).filter(([key])=>key.startsWith('soil_moisture_')))}:null,
  weatherStatus:!aligned?'Location-matched weather unavailable':weatherStale?'Weather stale; refresh before assessment':record?'Modeled weather context available':'Selected weather time unavailable',
  flammability:{value:null,status:'not_quantified',reason:'Actual fuel moisture, fuel load, species, curing and structure materials are not measured. Land-cover labels and weather alone do not establish ignition probability or calibrated spread rates.'},
  visionEvidence:{used:false,reason:'Stock footage has no verified geographic connection to the selected area; unreviewed model labels are excluded.'},
  missingInputs:['Measured dead and live fuel moisture','Fuel load, species and curing','Structure construction materials','Validated local ignition / spread model'],
  note:'Developed land and wetlands can burn. Limited vegetation does not mean a safe area. Soil moisture is not vegetation fuel moisture; wind affects spread but does not determine material combustibility.'};
}
