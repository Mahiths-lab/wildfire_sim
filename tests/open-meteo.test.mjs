import test from 'node:test';
import assert from 'node:assert/strict';
import {OPEN_METEO_MODEL,VARIABLE_NAMES,WEATHER_VARIABLES,normalizeWeatherLocation,makeWeatherGrid,weatherIsStale,weatherTimeline,prepareWeatherDataset,toSimulationWeather,parseCoordinates} from '../lib/open-meteo-data.mjs';
import {buildOpenMeteoUrl,createOpenMeteoService,openMeteoEndpoint} from '../lib/open-meteo-service.mjs';
import {makeTerrainView} from '../lib/terrain-geo.mjs';
import {windVector} from '../lib/fire-model.mjs';
import {predictionEndpoint} from '../lib/llm-service.mjs';
import {weatherColor,WEATHER_LAYERS} from '../lib/weather-layer.mjs';

const NOW=Math.floor(Date.now()/3600000)*3600000,coords={lat:38.545,lon:-121.7394};
// Explicit synthetic transport fixtures: never shipped as weather readings.
function fixture(p=coords){
 const values=Object.fromEntries(VARIABLE_NAMES.map(k=>[k,k.startsWith('soil')?.25:10]));
 Object.assign(values,{wind_speed_10m:12,wind_direction_10m:0,wind_gusts_10m:20,temperature_2m:20,relative_humidity_2m:50,dew_point_2m:10,vapour_pressure_deficit:1,precipitation:1,rain:.6,showers:.4,shortwave_radiation:100});
 const time=Array.from({length:100},(_,i)=>NOW/1000-24*3600+i*3600),units=Object.fromEntries(VARIABLE_NAMES.map(k=>[k,WEATHER_VARIABLES[k].unit]));
 return {latitude:p.lat,longitude:p.lon,elevation:10,current_units:{time:'unixtime',...units},hourly_units:{time:'unixtime',...units},current:{time:NOW/1000,interval:900,...values},hourly:{time,...Object.fromEntries(VARIABLE_NAMES.map(k=>[k,time.map(()=>values[k])]))}};
}
function bundle(){return {model:OPEN_METEO_MODEL,fetchedAt:NOW,expiresAt:NOW+900000,locations:[normalizeWeatherLocation(fixture(),coords,NOW)]};}
const request=body=>new Request('https://local.example/api/open-meteo',{method:'POST',body:JSON.stringify(body)});

test('Open-Meteo uses an explicit verified native model, documented variables, bulk coordinates and UTC',()=>{
 const url=buildOpenMeteoUrl([coords,{lat:40,lon:-120}]);assert.equal(url.origin,'https://api.open-meteo.com');assert.equal(url.searchParams.get('models'),'dwd_icon_global_native');assert.equal(url.searchParams.get('latitude'),'38.545,40');assert.equal(url.searchParams.get('timeformat'),'unixtime');assert.equal(url.searchParams.get('forecast_hours'),'76');assert.equal(url.searchParams.get('past_hours'),'24');assert.ok(url.searchParams.get('hourly').includes('vapour_pressure_deficit'));assert.equal(url.searchParams.has('apikey'),false);
});
test('normalization preserves zero values, nullable moisture, units and modeled time semantics',()=>{
 const raw=fixture();raw.current.soil_moisture_0_to_1cm=null;raw.current.precipitation=0;raw.hourly.soil_moisture_1_to_3cm.fill(null);
 const data=normalizeWeatherLocation(raw,coords,NOW);assert.equal(data.current.values.precipitation,0);assert.equal(data.current.values.soil_moisture_0_to_1cm,null);assert.equal(data.current.kind,'current_modeled');assert.equal(data.hourly[0].kind,'past_modeled');assert.equal(data.hourly.at(-1).kind,'forecast');assert.equal(data.recent.completeHours,24);assert.ok(Math.abs(data.recent.rainfallMm24h-24)<1e-6);
 raw.hourly_units.soil_moisture_0_to_1cm='%';assert.throws(()=>normalizeWeatherLocation(raw,coords,NOW),/unit/);
});
test('invalid or mismatched timestamps and malformed arrays reject provider data',()=>{
 for(const modify of [r=>r.hourly.time.reverse(),r=>r.hourly.wind_speed_10m.pop(),r=>r.current.time=NaN,r=>r.latitude=999]){const raw=fixture();modify(raw);assert.throws(()=>normalizeWeatherLocation(raw,coords,NOW));}
 const raw=fixture();raw.hourly.rain[8]=null;assert.equal(normalizeWeatherLocation(raw,coords,NOW).recent.rainfallMm24h,null);
});
test('grid sampling respects the native model scale and small maps do not invent resolution',()=>{
 for(const width of [2,10,40,80]){const view=makeTerrainView(coords.lat,coords.lon,width,700,360),grid=makeWeatherGrid(view,coords,13,4);assert.ok(grid.coordinates.length<=17);assert.ok(grid.columns===1||width/grid.columns>=13);assert.ok(grid.rows===1||view.heightMeters/1000/grid.rows>=13);if(width<13)assert.equal(grid.cells.length,1);}
 assert.deepEqual(parseCoordinates('38.545, -121.7394'),coords);assert.equal(parseCoordinates('Davis, California'),null);assert.throws(()=>parseCoordinates('91, 0'));
});
test('cache deduplicates simultaneous bulk requests and only fetches uncached coordinates',async()=>{
 let calls=0;const service=createOpenMeteoService({now:()=>NOW,fetcher:async url=>{calls++;const lats=url.searchParams.get('latitude').split(',').map(Number),lons=url.searchParams.get('longitude').split(',').map(Number);return Response.json(lats.map((lat,i)=>fixture({lat,lon:lons[i]})));}});
 const [a,b]=await Promise.all([service.getWeather([coords]),service.getWeather([coords])]);assert.equal(calls,1);assert.equal(a.locations.length,1);assert.equal(b.model.id,OPEN_METEO_MODEL.id);assert.equal((await service.getWeather([coords])).cache.hit,true);await service.getWeather([coords,{lat:40,lon:-120}]);assert.equal(calls,2);
});
test('expired cache refreshes and distinct requested samples may share one model cell',async()=>{
 let time=NOW,calls=0;const service=createOpenMeteoService({now:()=>time,fetcher:async url=>{calls++;return Response.json(url.searchParams.get('latitude').split(',').map(()=>fixture()));}});
 const points=[coords,{lat:38.55,lon:-121.74}];assert.equal((await service.getWeather(points)).uniqueModelCells,1);time+=901000;await service.getWeather(points);assert.equal(calls,2);
});
test('provider 429 respects Retry-After and cooldown prevents repeat upstream calls',async()=>{
 let calls=0;const service=createOpenMeteoService({now:()=>NOW,fetcher:async()=>{calls++;return new Response('',{status:429,headers:{'Retry-After':'120'}});}});
 const a=await openMeteoEndpoint(request({coordinates:[coords]}),service),b=await openMeteoEndpoint(request({coordinates:[coords]}),service);assert.equal(a.status,429);assert.equal(a.headers.get('Retry-After'),'120');assert.equal(b.status,429);assert.equal(calls,1);assert.equal((await b.json()).locations,undefined);
});
test('endpoint validates coordinate bounds, request size, method, origin and malformed upstream responses',async()=>{
 const service=createOpenMeteoService({now:()=>NOW,fetcher:async()=>Response.json({current:{}})});
 for(const points of [[],Array(26).fill(coords),[{lat:0,lon:200}],[{lat:'38',lon:0}]])assert.equal((await openMeteoEndpoint(request({coordinates:points}),service)).status,400);
 assert.equal((await openMeteoEndpoint(new Request('https://local.example/api/open-meteo'))).status,405);
 assert.equal((await openMeteoEndpoint(new Request('https://local.example/api/open-meteo',{method:'POST',headers:{origin:'https://evil.example'},body:'{}'}))).status,403);
 assert.equal((await openMeteoEndpoint(request({coordinates:[coords]}),service)).status,502);
 assert.equal((await openMeteoEndpoint(request(null),service)).status,400);
 assert.equal((await openMeteoEndpoint(new Request('https://local.example/api/open-meteo',{method:'POST',body:'x'.repeat(9000)}),service)).status,413);
});
test('ML interface preserves source, units, missingness and stale status; future selection stays a forecast',()=>{
 const b=bundle(),data=prepareWeatherDataset(b,NOW);assert.equal(data.units.soil_moisture_0_to_1cm,'m³/m³');assert.equal(data.modelRunInitializedAt,null);assert.ok(data.soilMoistureNote.includes('not live'));assert.equal(weatherIsStale(b,NOW+901000),true);assert.throws(()=>toSimulationWeather(b,0,null,'Test',NOW+901000),/stale/);
 const times=weatherTimeline(b,72,NOW),forecast=toSimulationWeather(b,0,times[23],'Test',NOW);assert.equal(forecast.sampleKind,'forecast');assert.equal(forecast.source,'Open-Meteo');assert.equal(forecast.current.environment.soil_moisture_0_to_1cm,.25);assert.ok(forecast.anchorEpoch>NOW/1000);assert.ok(windVector(forecast.current.windDegree).y>.99);assert.equal(times.length,72);
});
test('geocoding returns explicit candidates, caches searches and never guesses an ambiguous match',async()=>{
 let calls=0;const service=createOpenMeteoService({now:()=>NOW,fetcher:async url=>{calls++;assert.equal(url.hostname,'geocoding-api.open-meteo.com');return Response.json({results:[{id:1,name:'Davis',admin1:'California',country:'United States',latitude:38.545,longitude:-121.7394},{id:2,name:'Davis',admin1:'Oklahoma',latitude:34.5,longitude:-97.1}]});}});
 const a=await service.geocode('Davis');assert.equal(a.results.length,2);await service.geocode('davis');assert.equal(calls,1);
});
test('moisture layer keeps missing gray and does not confuse soil units with humidity percentages',()=>{
 assert.equal(weatherColor(null,WEATHER_LAYERS.soilSurface),'#8d949a');assert.notEqual(weatherColor(0,WEATHER_LAYERS.soilSurface),weatherColor(.6,WEATHER_LAYERS.soilSurface));assert.equal(WEATHER_LAYERS.humidity.unit,'%');assert.equal(WEATHER_LAYERS.soilSurface.unit,'m³/m³');
});
test('Hugging Face receives modeled moisture context, explicit units and the unchanged user fuel setting',async()=>{
 const b=bundle();b.fetchedAt=Date.now();b.expiresAt=Date.now()+900000;const weather=toSimulationWeather(b,0,null,'Test');let input,system;
 const response=await predictionEndpoint(new Request('https://local.example/api/predict',{method:'POST',body:JSON.stringify({token:'hf_TEST',weather,density:65,moisture:12})}),{},async(_,options)=>{const request=JSON.parse(options.body);input=JSON.parse(request.messages[1].content);system=request.messages[0].content;return Response.json({choices:[{message:{content:JSON.stringify({summary:'TEST FIXTURE',factors:[],steps:[60,120,180].map(minute=>({minute,bearing_deg:180,head_rate_m_min:1,direction_uncertainty_deg:45}))})}}]});});
 assert.equal(response.status,200);assert.ok(input.weather_source.includes('modeled'));assert.equal(input.fuel_moisture_percent,12);assert.equal(input.current.modeled_environment.soil_moisture_0_to_1cm,.25);assert.equal(input.environment_units.soil_moisture_0_to_1cm,'m³/m³');assert.ok(system.includes('NEVER interpret it as live vegetation'));
});
