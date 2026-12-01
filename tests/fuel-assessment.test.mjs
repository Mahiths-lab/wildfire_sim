import test from 'node:test';
import assert from 'node:assert/strict';
import {LAND_COVER_SOURCE,makeFuelSamples,normalizeLandCover,assessAreaFuelWeather} from '../lib/fuel-assessment.mjs';
import {landCoverEndpoint} from '../lib/land-cover-service.mjs';
const center={lat:38.545,lon:-121.7394},now=Date.now();
const points=makeFuelSamples(center);
function raw(codes=Array(9).fill('42'),p=points){return {samples:codes.map((value,locationId)=>({value,locationId,location:{x:p[locationId].lon,y:p[locationId].lat},resolution:30,attributes:{Year:2025,Version:LAND_COVER_SOURCE.version}}))};}
const request=(coordinates=points,headers={})=>new Request('https://local.test/api/land-cover',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify({coordinates})});
test('sparse geographic samples preserve location, scale and unavailable classes',()=>{
 assert.equal(points.length,9);assert.deepEqual(points[4],center);
 assert.throws(()=>makeFuelSamples(center,20));
 const land=normalizeLandCover(raw(['42','24','NoData','31','11','52','71','90','255']),points,now);
 assert.equal(land.samples[0].label,'Evergreen forest');assert.equal(land.samples[1].fuelEvidence,'mixed_developed');
 assert.equal(land.samples[2].code,null);assert.equal(land.samples[8].code,null);
 assert.equal(land.samples[7].fuelEvidence,'potential_vegetation');
 assert.equal(normalizeLandCover({samples:[]},points,now).samples.filter(p=>p.code===null).length,9);
});
test('incorrect years, resolution, coordinates and duplicate sample ids reject',()=>{
 for(const mutate of [s=>s.attributes.Year=2024,s=>s.resolution=1000,s=>s.location.x=1,s=>s.locationId=8]){
  const data=raw();mutate(data.samples[0]);assert.throws(()=>normalizeLandCover(data,points,now));
 }
});
test('material context never becomes ignition probability or measured fuel moisture',()=>{
 const cover=normalizeLandCover(raw(),points,now);
 const weather={model:{id:'test',resolutionKm:13},expiresAt:now+1000,locations:[{requested:center,current:{timestamp:Math.floor(now/1000),kind:'current_modeled',validAt:new Date(now).toISOString(),values:{relative_humidity_2m:20,soil_moisture_0_to_1cm:.03}},recent:{rainfallMm24h:0}}]};
 const a=assessAreaFuelWeather(cover,weather,null,now);
 assert.match(a.materialSummary,/Vegetation/);assert.equal(a.flammability.value,null);assert.equal(a.visionEvidence.used,false);
 assert.equal(a.weather.values.relativeHumidityPercent,20);assert.equal(a.landCover.vegetatedSampleCount,9);
 assert.equal(assessAreaFuelWeather(cover,{...weather,expiresAt:now-1},null,now).weather,null);
 assert.equal(assessAreaFuelWeather(cover,{...weather,locations:[{...weather.locations[0],requested:{lat:10,lon:10}}]},null,now).weather,null);
 const future={timestamp:Math.floor(now/1000)+3600,kind:'forecast',validAt:new Date(now+3600000).toISOString(),values:weather.locations[0].current.values};
 const forecast={...weather,locations:[{...weather.locations[0],hourly:[future]}]};
 assert.equal(assessAreaFuelWeather(cover,forecast,future.timestamp,now).weather.kind,'forecast');
});
test('land-cover API uses bounded bulk requests, fixed provider and actual year, and caches',async()=>{
 let calls=0;
 const fetcher=async url=>{calls++;const u=new URL(url);assert.equal(u.hostname,'di-nlcd.img.arcgis.com');assert.equal(JSON.parse(u.searchParams.get('geometry')).points.length,9);assert.equal(JSON.parse(u.searchParams.get('mosaicRule')).where,'Year=2025');assert.equal(JSON.parse(u.searchParams.get('renderingRule')).rasterFunction,'None');return Response.json(raw());};
 const [a,b]=await Promise.all([landCoverEndpoint(request(),fetcher,now),landCoverEndpoint(request(),fetcher,now)]);
 assert.equal(a.status,200);assert.equal(b.status,200);assert.equal(calls,1);
 assert.equal((await (await landCoverEndpoint(request(),fetcher,now)).json()).cacheHit,true);
});
test('API failures and invalid requests never fabricate fuel classes',async()=>{
 assert.equal((await landCoverEndpoint(new Request('https://local.test/api/land-cover'),null,now)).status,405);
 assert.equal((await landCoverEndpoint(request(points,{Origin:'https://other.test'}),null,now)).status,403);
 assert.equal((await landCoverEndpoint(request(points.slice(0,2)),null,now)).status,400);
 const p=makeFuelSamples({lat:40,lon:-120});
 assert.equal((await landCoverEndpoint(request(p),async()=>Response.json({error:{code:500}}),now)).status,502);
 const limited=await landCoverEndpoint(request(p),async()=>new Response('',{status:429,headers:{'Retry-After':'90'}}),now);
 assert.equal(limited.status,429);assert.equal(limited.headers.get('retry-after'),'90');
 let called=false;assert.equal((await landCoverEndpoint(request(p),async()=>{called=true;},now+1)).status,429);assert.equal(called,false);
});
