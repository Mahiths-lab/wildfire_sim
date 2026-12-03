import test from 'node:test';
import assert from 'node:assert/strict';
import {paddedView,makeTerrainView,resizeTerrainCenter,panTerrainCenter,worldPoint,locationAt,terrainTiles,decodeTerrarium,zoomTerrainSpan,terrainSummary} from '../lib/terrain-geo.mjs';
import {terrainTileEndpoint} from '../lib/terrain-service.mjs';
import {GRID,buildArrivalTimes,summarizeFire,makeDemoWeather} from '../lib/fire-model.mjs';
import {predictionEndpoint} from '../lib/llm-service.mjs';

test('Mercator center round-trips to Davis, including west longitude',()=>{const view=makeTerrainView(38.545,-121.7394,10,700,360),p=locationAt(view,.5,.5);assert.ok(Math.abs(p.lat-38.545)<1e-8);assert.ok(Math.abs(p.lon+121.7394)<1e-8);assert.equal(view.widthMeters,10000);assert.ok(Math.abs(view.heightMeters-10000*360/700)<1e-8);assert.throws(()=>worldPoint(89,0));});

test('right-drag moves the geographic center opposite to cursor motion without changing scale',()=>{
 const view=makeTerrainView(38.545,-121.7394,10,700,360),next=panTerrainCenter(view,175,90,700,360),expected=locationAt(view,.25,.25);
 assert.ok(next.lon<view.lon&&next.lat>view.lat);
 assert.ok(Math.abs(next.lon-expected.lon)<1e-9&&Math.abs(next.lat-expected.lat)<1e-9);
 const moved=makeTerrainView(next.lat,next.lon,view.spanKm,700,360);
 assert.equal(moved.widthMeters,view.widthMeters);assert.equal(moved.heightMeters,view.heightMeters);assert.notEqual(moved.id,view.id);
});

test('pan wraps the date line and bounds extreme drags to a loadable polar viewport',()=>{
 const view=makeTerrainView(35,179.99,80,700,360),wrapped=panTerrainCenter(view,-350,0,700,360);
 assert.ok(wrapped.lon<0&&wrapped.lon>=-180);
 for(const dy of [-1e7,1e7]){const next=panTerrainCenter(view,0,dy,700,360);assert.ok(Math.abs(next.lat)<=85);const moved=makeTerrainView(next.lat,next.lon,80,700,360);assert.ok(moved.top>=0&&moved.top+moved.worldHeight<=1);}
 assert.throws(()=>panTerrainCenter(view,NaN,0,700,360));assert.throws(()=>panTerrainCenter(view,0,0,0,360));
});
test('map and elevation use a shared geographic footprint and bounded tile counts',()=>{const view=makeTerrainView(38.545,-121.7394,10,700,360);for(const z of [view.demZoom,view.mapZoom]){const tiles=terrainTiles(view,z);assert.ok(tiles.length>0&&tiles.length<=36);assert.ok(tiles.every(t=>t.x>=0&&t.x<2**z&&t.y>=0&&t.y<2**z));}const dateLine=makeTerrainView(35,179.99,80,700,360);assert.ok(terrainTiles(dateLine,dateLine.demZoom).every(t=>t.x>=0&&t.x<2**t.z));assert.ok(Math.abs(locationAt(dateLine,.5,.5).lon-179.99)<1e-8);});
test('Terrarium RGB decodes exact positive and negative meter values',()=>{assert.equal(decodeTerrarium(128,0,0),0);assert.equal(decodeTerrarium(128,22,128),22.5);assert.equal(decodeTerrarium(127,255,0),-1);});
test('trackpad wheel and pinch change terrain size within 2–80 km',()=>{assert.ok(zoomTerrainSpan(10,-50)<10);assert.ok(zoomTerrainSpan(10,50)>10);assert.ok(zoomTerrainSpan(10,-5,true)<zoomTerrainSpan(10,-5,false));assert.equal(zoomTerrainSpan(2,-100,true),2);assert.equal(zoomTerrainSpan(80,100,true),80);});
test('resizing around an off-center ignition preserves its geographic location at every zoom',()=>{
 for(const lon of [-121.7394,179.99])for(const ignition of [{x:.24,y:.31},{x:.87,y:.83},{x:.5,y:.5}]){
  let view=makeTerrainView(38.545,lon,10,700,360);const point=locationAt(view,ignition.x,ignition.y);
  for(const span of [2,80,8.2,10]){const center=resizeTerrainCenter(view,ignition,span);view=makeTerrainView(center.lat,center.lon,span,700,360);const after=locationAt(view,ignition.x,ignition.y);assert.ok(Math.abs(after.lat-point.lat)<1e-9);assert.ok(Math.abs(after.lon-point.lon)<1e-9);assert.equal(view.spanKm,span);}
 }
});
test('model distance and hectares reflect a changing rectangular terrain area',()=>{const w={...makeDemoWeather(),hours:[]},a=buildArrivalTimes(w,65,12,{x:.5,y:.5},null,{widthMeters:10000,heightMeters:5000}),b=buildArrivalTimes(w,65,12,{x:.5,y:.5},null,{widthMeters:20000,heightMeters:10000}),center=(GRID-1)/2*(GRID+1);assert.ok(b[center+1]>a[center+1]*1.8);assert.ok(Math.abs(summarizeFire(a,0,{widthMeters:10000,heightMeters:5000}).hectares-10000*5000/(GRID*GRID)/10000)<1e-6);});
test('real upslope elevations accelerate uphill propagation in the exploratory model',()=>{const base=makeDemoWeather(),w={...base,hours:[],current:{...base.current,windKph:0}},elevations=Float32Array.from({length:GRID*GRID},(_,i)=>(i%GRID)*8),terrain={widthMeters:10000,heightMeters:10000,elevations,grid:GRID},a=buildArrivalTimes(w,65,12,{x:.5,y:.5},null,terrain),center=(GRID-1)/2*(GRID+1);assert.ok(a[center+2]<a[center-2]);});
test('terrain context preserves measured height, compass slope and correct ignition coordinates',()=>{const view=makeTerrainView(38.545,-121.7394,10,700,360),elevations=Float32Array.from({length:GRID*GRID},(_,i)=>(i%GRID)*2),summary=terrainSummary({...view,grid:GRID,elevations,minElevation:0,maxElevation:2*(GRID-1)},{x:.5,y:.5});assert.equal(summary.ignition_elevation_m,GRID-1);assert.ok(summary.slope_percent_from_ignition.E>0);assert.ok(summary.slope_percent_from_ignition.W<0);assert.ok(Math.abs(summary.ignition_location.lon+121.7394)<1e-6);});
test('terrain proxy only allows supported image providers and valid tile coordinates',async()=>{for(const path of ['/api/terrain/other/12/1/1','/api/terrain/dem/15/1/1','/api/terrain/map/12/5000/1']){const r=await terrainTileEndpoint(new Request('https://local.example'+path),()=>{throw new Error('must not fetch');});assert.equal(r.status,400);}assert.equal((await terrainTileEndpoint(new Request('https://local.example/api/terrain/dem/12/1/1',{method:'POST'}))).status,405);});
test('terrain proxy deduplicates requests, preserves image bytes and caches tiles',async()=>{let calls=0;const fetcher=async url=>{calls++;assert.equal(url,'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/660/1570.png');return new Response(new Uint8Array([137,80,78,71]),{headers:{'Content-Type':'image/png'}});};const make=()=>new Request('https://local.example/api/terrain/dem/12/660/1570');const [a,b]=await Promise.all([terrainTileEndpoint(make(),fetcher),terrainTileEndpoint(make(),fetcher)]);assert.equal(calls,1);assert.equal(a.headers.get('content-type'),'image/png');assert.deepEqual([...new Uint8Array(await b.arrayBuffer())],[137,80,78,71]);assert.equal((await terrainTileEndpoint(make(),fetcher)).status,200);assert.equal(calls,1);});
test('HF request receives sanitized terrain measurements as numerical context',async()=>{const view=makeTerrainView(38.545,-121.7394,10,700,360),terrain=terrainSummary({...view,grid:GRID,elevations:new Float32Array(GRID*GRID).fill(16),minElevation:16,maxElevation:16},{x:.5,y:.5});let sent;const output={summary:'TEST: model terrain context',factors:['Flat measured terrain'],steps:[60,120,180].map(minute=>({minute,bearing_deg:0,head_rate_m_min:5,direction_uncertainty_deg:45}))};const r=await predictionEndpoint(new Request('https://local.example/api/predict',{method:'POST',body:JSON.stringify({token:'hf_TEST',weather:makeDemoWeather(),density:65,moisture:12,terrain})}),{},async(_,options)=>{sent=JSON.parse(options.body);return Response.json({choices:[{message:{content:JSON.stringify(output)}}]});});assert.equal(r.status,200);const input=JSON.parse(sent.messages[1].content);assert.equal(input.measured_terrain.ignition_elevation_m,16);assert.equal(input.measured_terrain.width_km,10);assert.ok(sent.messages[0].content.includes('separate bounded slope adjustment'));});
test('preload ring covers the viewport on every side so panning reveals loaded tiles',()=>{
 const view=makeTerrainView(38.545,-121.7394,10,700,360),ring=paddedView(view,.5),visible=terrainTiles(view,view.mapZoom),outer=terrainTiles(ring,view.mapZoom,240),key=t=>`${t.column}:${t.row}`;
 assert.ok(Math.abs(ring.left-(view.left-view.worldWidth/2))<1e-12&&Math.abs(ring.worldHeight-view.worldHeight*2)<1e-12);
 const keys=new Set(outer.map(key));assert.ok(visible.every(t=>keys.has(key(t))));assert.ok(outer.length>visible.length);
 assert.throws(()=>paddedView(view,-1));
});
test('satellite place-name labels come only from the fixed Esri reference layer',async()=>{let requested;const fetcher=async url=>{requested=url;return new Response(new Uint8Array([137,80,78,71]),{headers:{'Content-Type':'image/png'}});};
 const r=await terrainTileEndpoint(new Request('https://local.example/api/terrain/labels/12/661/1571'),fetcher);assert.equal(r.status,200);
 assert.equal(requested,'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/12/1571/661');
 assert.equal((await terrainTileEndpoint(new Request('https://local.example/api/terrain/labels/17/1/1'),fetcher)).status,400);});
test('place labels are recolored to one shared color with a dark halo',async()=>{
 const {uniformLabelColors}=await import('../lib/terrain-client.mjs');
 const px=[[255,255,255,255],[255,235,150,255],[230,200,120,255],[20,20,20,200],[60,50,40,160],[0,0,0,0]];
 const out=uniformLabelColors(new Uint8ClampedArray(px.flat()));
 for(let k=0;k<3;k++)assert.deepEqual(Array.from(out.slice(k*4,k*4+3)),[255,255,255]);
 assert.deepEqual(Array.from(out.slice(12,16)),[0,0,0,200]);assert.deepEqual(Array.from(out.slice(16,20)),[0,0,0,160]);
 assert.equal(out[23],0);
});
test('display units: km/h ↔ mph and °C ↔ °F round-trip',async()=>{
 const {kphToMph,mphToKph,cToF,fToC}=await import('../lib/units.mjs');
 assert.ok(Math.abs(kphToMph(100)-62.137)<.001);assert.ok(Math.abs(mphToKph(kphToMph(37))-37)<1e-9);
 assert.equal(cToF(0),32);assert.equal(cToF(100),212);assert.ok(Math.abs(fToC(cToF(29))-29)<1e-9);
});
