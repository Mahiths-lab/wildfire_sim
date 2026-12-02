import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FUEL_MODELS,TON_ACRE_TO_KG_M2,describeFuelModel,normalizeLandfire,LANDFIRE_LAYERS} from '../lib/landfire-fuels.mjs';
import {landfireEndpoint,landfireSampleUrl} from '../lib/landfire-service.mjs';
import {makeFuelSamples} from '../lib/fuel-assessment.mjs';
import {emcSimard,stepTimelag,deadFuelMoistureSeries,deadFuelMoistureAt} from '../lib/dead-fuel-moisture.mjs';

const points=makeFuelSamples({lat:38.7,lon:-120.6});
const raw=(values={fbfm40:'165',cc:'55',ch:'250',cbh:'15',cbd:'12'},p=points)=>Object.fromEntries(Object.keys(LANDFIRE_LAYERS).map(layer=>[layer,{samples:p.map((q,locationId)=>({locationId,location:{x:q.lon,y:q.lat},resolution:30,value:values[layer]}))}]));
const req=(body,headers={})=>new Request('https://local.test/api/landfire',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});

test('Scott & Burgan table matches the Python pipeline in SI units',()=>{
 assert.equal(Object.keys(FUEL_MODELS).length,40);
 assert.ok(Math.abs(FUEL_MODELS[101].load1hKgM2-0.1*TON_ACRE_TO_KG_M2)<1e-9);
 assert.ok(Math.abs(FUEL_MODELS[145].depthM-6*0.3048)<1e-9);
 const py=readFileSync(new URL('../pipeline/fuel_models.py',import.meta.url),'utf8');
 for(const m of Object.values(FUEL_MODELS))assert.ok(py.includes(`\n${m.name},`)||py.includes(`"""${m.name},`),m.name);
 assert.equal(describeFuelModel(98).burnable,false);assert.equal(describeFuelModel(91).group,'NB');
 assert.equal(describeFuelModel(null).label,'Unavailable');assert.equal(describeFuelModel(7).burnable,null);
});
test('LANDFIRE samples normalise with units, provenance labels and missing values',()=>{
 const f=normalizeLandfire(raw(),points,1);
 assert.equal(f.samples.length,9);assert.equal(f.samples[0].fuelModel.name,'TU5');
 assert.equal(f.samples[0].canopyHeightM,25);assert.equal(f.samples[0].canopyBaseHeightM,1.5);assert.equal(f.samples[0].canopyBulkDensityKgM3,0.12);
 assert.ok(f.meanAssignedLoadKgM2.total>2&&f.meanAssignedLoadKgM2.total<3.2);
 assert.match(f.interpretation,/not field measurements/);assert.match(f.interpretation,/fuel-density percentage/);
 const partial=raw();partial.cc.samples=partial.cc.samples.slice(0,4);partial.fbfm40.samples[2].value='NoData';
 const g=normalizeLandfire(partial,points,1);assert.equal(g.samples[5].canopyCoverPct,null);assert.equal(g.samples[2].fuelModel.label,'Unavailable');
 for(const mutate of [r=>r.fbfm40.samples[0].resolution=90,r=>r.cc.samples[0].location.x=0,r=>r.ch.samples[1].locationId=0,r=>{r.cbd={}}]){const r=raw();mutate(r);assert.throws(()=>normalizeLandfire(r,points,1));}
});
test('LANDFIRE proxy: fixed provider, validation, coalescing, cache and rate limits',async()=>{
 const urls=[];let calls=0;
 const fetcher=async url=>{calls++;urls.push(String(url));const layer=Object.entries(LANDFIRE_LAYERS).find(([,d])=>String(url).includes(d.service))[0];return Response.json(raw()[layer]);};
 assert.equal((await landfireEndpoint(new Request('https://local.test/api/landfire'),fetcher,1)).status,405);
 assert.equal((await landfireEndpoint(req({coordinates:points.slice(0,3)}),fetcher,1)).status,400);
 assert.equal((await landfireEndpoint(req({coordinates:points},{origin:'https://evil.test'}),fetcher,1)).status,403);
 const [a,b]=await Promise.all([landfireEndpoint(req({coordinates:points}),fetcher,1000),landfireEndpoint(req({coordinates:points}),fetcher,1000)]);
 assert.equal(a.status,200);assert.equal(b.status,200);assert.equal(calls,5);
 assert.ok(urls.every(u=>u.startsWith('https://lfps.usgs.gov/arcgis/rest/services/Landfire_LF2025/')));
 const cached=await (await landfireEndpoint(req({coordinates:points}),fetcher,2000)).json();assert.equal(cached.cacheHit,true);assert.equal(calls,5);
 const other=makeFuelSamples({lat:39.1,lon:-121.1});
 const limited=await landfireEndpoint(req({coordinates:other}),async()=>new Response('',{status:429,headers:{'retry-after':'120'}}),5000);
 assert.equal(limited.status,429);
 const failed=await landfireEndpoint(req({coordinates:makeFuelSamples({lat:36,lon:-119})}),async()=>new Response('bad',{status:500}),500000);
 assert.equal(failed.status,502);assert.match((await failed.json()).error,/No substitute/);
 assert.match(landfireSampleUrl('cbd',points),/LF2025_CBD_CONUS\/ImageServer\/getSamples/);
});
test('dead fuel moisture: EMC, timelag response, rain wetting, no 100 % clip, spin-up and gaps',()=>{
 assert.ok(emcSimard(35,10)<emcSimard(35,60));assert.equal(emcSimard(null,20),null);
 assert.ok(Math.abs(stepTimelag(30,5,1,24)-5)<1e-6);assert.ok(stepTimelag(150,5,1000,24)>100);
 assert.ok(stepTimelag(8,8,10,1,20)>stepTimelag(8,8,10,1,0));
 const t0=1800000000,hourly=Array.from({length:40},(_,i)=>({timestamp:t0+i*3600,values:{temperature_2m:30,relative_humidity_2m:i<20?80:15,precipitation:0}}));
 const s=deadFuelMoistureSeries(hourly);
 assert.equal(s[1].tenHourPct,null);assert.equal(s[2].oneHourPct,null);assert.ok(s[5].oneHourPct>0);
 assert.ok(s[30].oneHourPct<s[30].tenHourPct);   // drying: 1-h responds faster than 10-h
 const gap=[...hourly.slice(0,10),...hourly.slice(12)];assert.equal(deadFuelMoistureSeries(gap)[10].spinupHours,0);
 const at=deadFuelMoistureAt({hourly,current:{timestamp:t0+30*3600+900}});
 assert.equal(at.timestamp,t0+30*3600);assert.match(at.caveat,/not measured/);
});
