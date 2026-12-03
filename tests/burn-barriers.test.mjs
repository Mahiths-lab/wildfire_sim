import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {GRID,buildArrivalTimes,makeDemoWeather,summarizeFire} from '../lib/fire-model.mjs';
import {barrierView,barrierDimensions,barrierExportParameters,decodeBurnBarriers,ignitionBarrier,EMPTY_BURN_MASK} from '../lib/burn-barriers.mjs';
import {landCoverGridEndpoint} from '../lib/land-cover-grid-service.mjs';
import {LAND_COVER_SOURCE} from '../lib/fuel-assessment.mjs';
const input={lat:39.03,lon:-120.83,spanKm:2,aspect:1},view=barrierView(input),size=barrierDimensions(view),now=Date.now();
const request=(value=input,headers={})=>new Request('https://local.test/api/land-cover/grid',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(value)});
const catalog=(year=2025)=>Response.json({features:[{attributes:{OBJECTID:41,Year:year,Version:LAND_COVER_SOURCE.version}}]});
const png=fs.readFileSync(new URL('./fixtures/burn-barriers.png',import.meta.url));
function pixels(){const p=new Uint8ClampedArray(size.width*size.height*4);for(let i=0;i<p.length;i+=4)p.set([42,42,42,255],i);return p;}

test('water barriers stop baseline and LLM surface spread; blocked ignition has zero burned area',()=>{
 const mask=new Uint8Array(GRID*GRID);mask.fill(1);const m=(GRID-1)/2;for(let y=0;y<GRID;y++)mask[y*GRID+m]=0;
 const weather=makeDemoWeather(),ignition={x:(m-.5)/GRID,y:(m+.5)/GRID},terrain={widthMeters:2000,heightMeters:2000};
 for(const prediction of [null,{steps:[{minute:180,bearingDeg:90,headRate:200}]}]){
  const arrivals=buildArrivalTimes(weather,65,12,ignition,prediction,terrain,1,mask);
  assert.equal(arrivals[m*GRID+m],Infinity);assert.equal(arrivals[m*GRID+m+1],Infinity);
  assert.ok(arrivals.filter(Number.isFinite).length>1);
 }
 const water=buildArrivalTimes(weather,65,12,{x:.5,y:.5},null,terrain,1,mask);
 assert.equal(water.filter(Number.isFinite).length,0);assert.equal(summarizeFire(water,180,terrain).hectares,0);
 assert.equal(buildArrivalTimes(weather,65,12,ignition,null,terrain,1,EMPTY_BURN_MASK).filter(Number.isFinite).length,0);
 assert.throws(()=>buildArrivalTimes(weather,65,12,ignition,null,terrain,1,new Uint8Array(1)));
});
test('diagonal travel cannot cut between blocked corners',()=>{
 const mask=new Uint8Array(GRID*GRID);mask.fill(1);const m=(GRID-1)/2;for(const [x,y] of [[m-1,m],[m+1,m],[m,m-1],[m,m+1]])mask[y*GRID+x]=0;
 const times=buildArrivalTimes(makeDemoWeather(),65,12,{x:.5,y:.5},null,{widthMeters:2000,heightMeters:2000},1,mask);
 assert.equal(times.filter(Number.isFinite).length,1);
});
test('raster cells conservatively preserve water, ice and unknown without treating wetlands or developed land as barriers',()=>{
 const p=pixels();
 const set=(x,y,c,alpha=255)=>p.set([c,c,c,alpha],(y*size.width+x)*4);
 set(33,33,11);set(0,0,12);set(66,66,0,0);set(20,20,90);set(10,10,24);
 const cover=decodeBurnBarriers(p,size.width,size.height,{...view,id:'mapped'});
 assert.ok(cover.waterCells>=1);assert.ok(cover.iceCells>=1);assert.ok(cover.unknownCells>=1);
 assert.match(ignitionBarrier(cover,{x:.5,y:.5}),/water/);
 assert.match(ignitionBarrier(cover,{x:0,y:0}),/ice/);
 assert.match(ignitionBarrier(cover,{x:1,y:1}),/unknown/);
 assert.equal(ignitionBarrier(cover,{x:20.5/67,y:20.5/67}),'');
 assert.equal(ignitionBarrier(cover,{x:10.5/67,y:10.5/67}),'');
 assert.match(ignitionBarrier(null,{x:.5,y:.5}),/paused/);
 p.set([11,12,13,255],0);assert.throws(()=>decodeBurnBarriers(p,size.width,size.height,view));
 assert.throws(()=>decodeBurnBarriers(p,121,121,view));
});
test('export footprint uses exact Mercator bounds, pinned year raster, nearest classes and no aspect adjustment',()=>{
 const q=barrierExportParameters(view,41);
 assert.equal(q.get('imageSR'),'3857');assert.equal(q.get('adjustAspectRatio'),'false');assert.equal(q.get('interpolation'),'RSP_NearestNeighbor');
 assert.equal(q.get('size'),'67,67');assert.deepEqual(JSON.parse(q.get('mosaicRule')).lockRasterIds,[41]);
 assert.deepEqual(JSON.parse(q.get('renderingRule')).rasterFunctionArguments.Colormap.find(c=>c[0]===11),[11,11,11,11]);
 assert.ok(Math.max(...Object.values(barrierDimensions(barrierView({...input,spanKm:80,aspect:2}))))<=1024);
 assert.throws(()=>barrierView({...input,aspect:99}));assert.throws(()=>barrierView({...input,lon:180}));
});
test('wrong catalog year rejects before requesting an image',async()=>{
 let calls=0;const result=await landCoverGridEndpoint(request(),async()=>{calls++;return catalog(2024);},now);
 assert.equal(result.status,502);assert.equal(calls,1);
});
test('grid API validates requests, pins metadata, caches and deduplicates real-image requests',async()=>{
 assert.equal((await landCoverGridEndpoint(new Request('https://local.test/api/land-cover/grid'),null,now)).status,405);
 assert.equal((await landCoverGridEndpoint(request(input,{Origin:'https://other.test'}),null,now)).status,403);
 assert.equal((await landCoverGridEndpoint(request({...input,lat:null}),null,now)).status,400);
 let calls=0;
 const fetcher=async url=>{calls++;const u=new URL(url);assert.equal(u.hostname,'di-nlcd.img.arcgis.com');return u.pathname.endsWith('/query')?catalog():new Response(png,{headers:{'Content-Type':'image/png'}});};
 const [a,b]=await Promise.all([landCoverGridEndpoint(request(),fetcher,now),landCoverGridEndpoint(request(),fetcher,now)]);
 assert.equal(a.status,200);assert.equal(b.status,200);assert.equal(calls,2);assert.equal(a.headers.get('X-Land-Cover-Year'),'2025');
 assert.deepEqual(Buffer.from(await b.arrayBuffer()),png);
 assert.equal((await landCoverGridEndpoint(request(),fetcher,now)).status,200);assert.equal(calls,2);
});
test('bad or rate-limited raster responses never become an unrestricted land mask',async()=>{
 const other={...input,lon:-120.8};
 assert.equal((await landCoverGridEndpoint(request(other),async()=>Response.json({error:{code:500}}),now)).status,502);
 const limited=await landCoverGridEndpoint(request(other),async()=>new Response('',{status:429,headers:{'Retry-After':'90'}}),now);
 assert.equal(limited.status,429);assert.equal(limited.headers.get('Retry-After'),'90');
 let called=false;assert.equal((await landCoverGridEndpoint(request(other),async()=>{called=true;},now+1)).status,429);assert.equal(called,false);
});
test('a cell is a water barrier only when water covers at least half of it; a pond pixel only thins its fuel',()=>{
 const wide=barrierView({lat:38.545,lon:-121.7394,spanKm:40,aspect:.5}),dims=barrierDimensions(wide);
 const p=new Uint8ClampedArray(dims.width*dims.height*4);for(let i=0;i<p.length;i+=4)p.set([42,42,42,255],i);
 const cellPixels=(cx,cy,fn)=>{for(let y=Math.floor(cy*dims.height/GRID);y<Math.ceil((cy+1)*dims.height/GRID);y++)for(let x=Math.floor(cx*dims.width/GRID);x<Math.ceil((cx+1)*dims.width/GRID);x++)fn(x,y);};
 // One water pixel (a farm pond or canal) in cell (100,100); cell (150,120) entirely water.
 let first=true;cellPixels(100,100,(x,y)=>{if(first){p.set([11,11,11,255],(y*dims.width+x)*4);first=false;}});
 cellPixels(150,120,(x,y)=>p.set([11,11,11,255],(y*dims.width+x)*4));
 const cover=decodeBurnBarriers(p,dims.width,dims.height,wide),pond=100*GRID+100,lake=120*GRID+150;
 assert.equal(cover.burnable[pond],1);assert.equal(cover.classes[pond],42);
 assert.ok(cover.waterFractions[pond]>0&&cover.waterFractions[pond]<.5);
 assert.equal(cover.burnable[lake],0);assert.equal(cover.kinds[lake],2);
 // Cells share edge pixels when a cell spans only a few land-cover pixels, so a neighbour may also qualify.
 assert.ok(cover.waterCells>=1&&cover.waterCells<=4);
});
