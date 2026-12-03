import {locationAt} from './terrain-geo.mjs';

export const OPEN_METEO_MODEL = Object.freeze({
 id:'dwd_icon_global_native',name:'DWD ICON Global Native',resolutionKm:13,
 resolutionNote:'Approximate native triangular grid spacing; not the terrain pixel resolution.',
 updateIntervalSeconds:21600,currentIntervalSeconds:900,
 documentation:'https://open-meteo.com/en/docs/dwd-api',
});
export const SOIL_DEPTHS=['0_to_1cm','1_to_3cm','3_to_9cm','9_to_27cm','27_to_81cm'];
export const WEATHER_VARIABLES=Object.freeze({
 wind_speed_10m:{unit:'km/h',min:0,max:500,meaning:'instant'},
 wind_direction_10m:{unit:'°',min:0,max:360,meaning:'meteorological_from'},
 wind_gusts_10m:{unit:'km/h',min:0,max:500,meaning:'preceding_interval_max'},
 temperature_2m:{unit:'°C',min:-100,max:70,meaning:'instant'},
 relative_humidity_2m:{unit:'%',min:0,max:100,meaning:'instant'},
 dew_point_2m:{unit:'°C',min:-120,max:70,meaning:'instant'},
 vapour_pressure_deficit:{unit:'kPa',min:0,max:30,meaning:'instant'},
 precipitation:{unit:'mm',min:0,max:2000,meaning:'preceding_interval_sum'},
 rain:{unit:'mm',min:0,max:2000,meaning:'preceding_interval_sum'},
 showers:{unit:'mm',min:0,max:2000,meaning:'preceding_interval_sum'},
 precipitation_probability:{unit:'%',min:0,max:100,meaning:'preceding_interval_probability',resolutionNote:'Derived from matching ICON ensemble members; its effective resolution can differ from the deterministic grid.'},
 shortwave_radiation:{unit:'W/m²',min:0,max:2000,meaning:'preceding_interval_mean'},
 ...Object.fromEntries(SOIL_DEPTHS.map(depth=>[`soil_moisture_${depth}`,{unit:'m³/m³',min:0,max:1,meaning:'soil_volumetric_water_content'}])),
});
export const VARIABLE_NAMES=Object.keys(WEATHER_VARIABLES);
export const isCoordinate=p=>p&&Number.isFinite(p.lat)&&Number.isFinite(p.lon)&&Math.abs(p.lat)<=85&&Math.abs(p.lon)<=180;
export function parseCoordinates(text){
 const match=String(text).trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
 if(!match)return null;const p={lat:Number(match[1]),lon:Number(match[2])};
 if(!isCoordinate(p))throw new Error('Use latitude −85 to 85 and longitude −180 to 180.');return p;
}
export function normalizeWeatherLocation(raw,requested,now=Date.now()){
 if(!isCoordinate({lat:raw?.latitude,lon:raw?.longitude})||!isCoordinate(requested))throw new Error('Invalid weather coordinates from provider.');
 const normalizeValues=(section,units,index)=>Object.fromEntries(VARIABLE_NAMES.map(name=>{
  const value=index==null?section?.[name]:section?.[name]?.[index],def=WEATHER_VARIABLES[name];
  if(units?.[name]!=null&&units[name]!==def.unit)throw new Error(`Unexpected unit for ${name}.`);
  return [name,Number.isFinite(value)&&value>=def.min&&value<=def.max?value:null];
 }));
 const times=raw.hourly?.time;
 if(!Array.isArray(times)||times.length<4||times.length>110||!times.every((t,i)=>Number.isInteger(t)&&(i===0||t-times[i-1]===3600)))throw new Error('Invalid hourly forecast timeline.');
 for(const name of VARIABLE_NAMES)if(raw.hourly[name]!=null&&(!Array.isArray(raw.hourly[name])||raw.hourly[name].length!==times.length))throw new Error('Mismatched forecast arrays.');
 if(raw.hourly_units?.time!=='unixtime'||raw.current_units?.time!=='unixtime'||!Number.isInteger(raw.current?.time)||raw.current.time>now/1000+900||![900,3600].includes(raw.current.interval))throw new Error('Invalid current modeled timestamp.');
 const hourly=times.map((timestamp,index)=>({timestamp,validAt:new Date(timestamp*1000).toISOString(),kind:timestamp>now/1000?'forecast':'past_modeled',intervalSeconds:3600,values:normalizeValues(raw.hourly,raw.hourly_units,index)}));
 const current={timestamp:raw.current.time,validAt:new Date(raw.current.time*1000).toISOString(),kind:'current_modeled',intervalSeconds:raw.current.interval===900?900:3600,values:normalizeValues(raw.current,raw.current_units,null)};
 const end=Math.floor(now/3600000)*3600,recent=hourly.filter(r=>r.timestamp>end-86400&&r.timestamp<=end);
 const total=name=>recent.length===24&&recent.every(r=>r.values[name]!=null)?recent.reduce((n,r)=>n+r.values[name],0):null;
 const rain=total('rain'),showers=total('showers');
 return {requested:{lat:requested.lat,lon:requested.lon},modelCell:{lat:raw.latitude,lon:raw.longitude,elevationM:Number.isFinite(raw.elevation)?raw.elevation:null},current,hourly,
  recent:{kind:'past_modeled',start:new Date((end-86400)*1000).toISOString(),end:new Date(end*1000).toISOString(),precipitationMm24h:total('precipitation'),rainfallMm24h:rain!=null&&showers!=null?rain+showers:null,completeHours:recent.length},
  missingVariables:VARIABLE_NAMES.filter(name=>current.values[name]==null&&hourly.every(r=>r.values[name]==null))};
}
export function weatherIsStale(bundle,now=Date.now()){
 return !bundle||now>bundle.expiresAt||bundle.locations.some(p=>now/1000-p.current.timestamp>5400);
}
export function weatherRecordAt(location,timestamp=null){return !location?null:timestamp==null?location.current:location.hourly.find(r=>r.timestamp===timestamp)||null;}
export function weatherTimeline(bundle,horizon=72,now=Date.now()){
 if(!bundle?.locations.length)return [];
 const start=bundle.locations[0].current.timestamp;
 return bundle.locations[0].hourly.filter(r=>r.timestamp>Math.max(start,Math.floor(now/3600000)*3600)&&r.timestamp<=start+horizon*3600).map(r=>r.timestamp);
}
export function makeWeatherGrid(view,selected,spacingKm=13,maxSide=3){
 if(!view||![13,20,40].includes(spacingKm)||![1,3,4].includes(maxSide)||!isCoordinate(selected))return null;
 const columns=maxSide===1?1:Math.min(maxSide,Math.max(1,Math.floor(view.widthMeters/1000/spacingKm))),rows=maxSide===1?1:Math.min(maxSide,Math.max(1,Math.floor(view.heightMeters/1000/spacingKm)));
 const coordinates=[{lat:selected.lat,lon:selected.lon}],cells=[];
 for(let row=0;row<rows;row++)for(let col=0;col<columns;col++){
  const p=locationAt(view,(col+.5)/columns,(row+.5)/rows);
  let index=coordinates.findIndex(c=>Math.abs(c.lat-p.lat)<1e-5&&Math.abs(c.lon-p.lon)<1e-5);
  if(index===-1){index=coordinates.length;coordinates.push(p);}
  cells.push({index,x0:col/columns,x1:(col+1)/columns,y0:row/rows,y1:(row+1)/rows});
 }
 return {coordinates,cells,columns,rows,viewId:view.id,spacingKm,maxSide};
}
export function prepareWeatherDataset(bundle,now=Date.now()){
 if(!bundle?.locations?.length)throw new Error('No weather data is loaded.');
 return {schema:'wildfire-weather/v1',source:'Open-Meteo',model:bundle.model,retrievedAt:new Date(bundle.fetchedAt).toISOString(),expiresAt:new Date(bundle.expiresAt).toISOString(),stale:weatherIsStale(bundle,now),
  modelRunInitializedAt:null,modelRunNote:'The Forecast API does not return the run initialization; retrieval time is not model issuance.',
  units:Object.fromEntries(VARIABLE_NAMES.map(k=>[k,WEATHER_VARIABLES[k].unit])),variableDefinitions:WEATHER_VARIABLES,
  soilMoistureNote:'Volumetric soil water content, not live vegetation or dead fuel moisture.',windDirectionConvention:'Meteorological FROM, degrees clockwise from north; flow bearing = (direction + 180) % 360.',
  records:bundle.locations.flatMap((location,index)=>[location.current,...location.hourly].map(record=>({locationIndex:index,coordinates:location.requested,modelCell:location.modelCell,...record,source:'Open-Meteo',model:bundle.model.id,resolutionKm:bundle.model.resolutionKm,retrievedAt:new Date(bundle.fetchedAt).toISOString()}))),
  recentPrecipitation:bundle.locations.map(p=>({coordinates:p.requested,...p.recent}))};
}
export function toSimulationWeather(bundle,index=0,timestamp=null,name='Selected coordinates',now=Date.now()){
 if(weatherIsStale(bundle,now))throw new Error('Weather data is stale. Refresh before using it in a scenario.');
 const location=bundle.locations[index],record=weatherRecordAt(location,timestamp);
 const adapt=r=>{const v=r.values;if(['wind_speed_10m','wind_direction_10m','wind_gusts_10m','temperature_2m','relative_humidity_2m'].some(k=>v[k]==null))throw new Error('Required wind, temperature or humidity data is missing.');return {windKph:v.wind_speed_10m,windDegree:v.wind_direction_10m,gustKph:v.wind_gusts_10m,tempC:v.temperature_2m,humidity:v.relative_humidity_2m,precipMm:v.precipitation,updatedEpoch:r.timestamp,epoch:r.timestamp,label:new Date(r.timestamp*1000).toISOString().slice(11,16),environment:{...v},sampleKind:r.kind};};
 if(!record||record.timestamp<now/1000-5400)throw new Error('The selected timestamp is no longer current. Choose a current or future time.');
 return {mode:'live',source:'Open-Meteo',sampleKind:record.kind,model:bundle.model,modelCell:location.modelCell,location:{name,region:'',country:'',lat:location.requested.lat,lon:location.requested.lon,tz:'UTC'},current:adapt(record),hours:location.hourly.filter(r=>r.timestamp>record.timestamp).slice(0,48).map(adapt),anchorEpoch:record.timestamp,fetchedAt:bundle.fetchedAt,expiresAt:bundle.expiresAt,forecastUnavailable:false,recent:location.recent};
}
