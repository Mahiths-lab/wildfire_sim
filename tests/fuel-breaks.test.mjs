import {overpassQuery,OVERPASS_ENDPOINTS,resetOverpassCooldown} from '../lib/overpass.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {GRID,makeDemoWeather,buildArrivalTimes,MAX_MINUTES} from '../lib/fire-model.mjs';
import {makeTerrainView,locationAt} from '../lib/terrain-geo.mjs';
import {normalizeRoads,rasterizeRoads} from '../lib/roads.mjs';
import {applyFuelBreaks,ignitionBarrier} from '../lib/burn-barriers.mjs';
import {makeSpatialFuel} from '../lib/spatial-fuel.mjs';
import {roadsEndpoint} from '../lib/road-service.mjs';

const view=makeTerrainView(38.545,-121.7394,3,1000,1000);
const cover=(code=42)=>({classes:new Uint8Array(GRID*GRID).fill(code),burnable:new Uint8Array(GRID*GRID).fill(1),kinds:new Uint8Array(GRID*GRID).fill(1)});
const way=(id,highway,points,v=view)=>({type:'way',id,tags:{highway},geometry:points.map(([x,y])=>{const p=locationAt(v,x,y);return {lat:p.lat,lon:p.lon};})});
const w={...makeDemoWeather(),hours:[]};w.current={...w.current,windDegree:270};
const burnedEast=(a,x0)=>{let n=0;for(let i=0;i<a.length;i++)if(Number.isFinite(a[i])&&i%GRID>x0)n++;return n;};

test('OSM roads rasterize to pavement fractions from length and assumed width',()=>{
 const roads=normalizeRoads({elements:[way(1,'motorway',[[.6,0],[.6,1]]),way(2,'footway',[[.1,0],[.1,1]]),{type:'node',id:3}]});
 assert.equal(roads.features.length,1);assert.equal(roads.features[0].widthM,26);
 const raster=rasterizeRoads(roads,view),cell=view.widthMeters/GRID,x=Math.floor(.6*GRID),y=Math.floor(GRID/2);
 assert.ok(Math.abs(raster.fractions[y*GRID+x]-Math.min(1,26/cell))<.02,'a vertical freeway covers width/cell of each cell it crosses');
 assert.equal(raster.fractions[y*GRID+10],0);
 assert.throws(()=>normalizeRoads({remark:'runtime error',elements:[]}));
});
test('a freeway is a fuel break: forest fire does not cross it, and roads/rock cannot be ignited',()=>{
 const roads=rasterizeRoads(normalizeRoads({elements:[way(1,'motorway',[[.6,0],[.6,1]])]}),view),x0=Math.floor(.6*GRID);
 const open=applyFuelBreaks(cover()),broken=applyFuelBreaks(cover(),roads);
 assert.ok(broken.roadCells>=GRID);
 const start={x:.3,y:.5},a=buildArrivalTimes(w,65,12,start,null,view,1,open.burnable,makeSpatialFuel(open)),b=buildArrivalTimes(w,65,12,start,null,view,1,broken.burnable,makeSpatialFuel(broken));
 assert.ok(burnedEast(a,x0)>0,'without roads the fire reaches the far side');assert.equal(burnedEast(b,x0),0);
 assert.match(ignitionBarrier(broken,{x:.6,y:.5}),/road/);
 const rock=applyFuelBreaks(cover(31));assert.ok(rock.burnable.every(v=>v===0));assert.match(ignitionBarrier(rock,{x:.5,y:.5}),/rock/);
});
test('on ~40 m cells a residential street removes fuel in proportion but fire still carries across it',()=>{
 const view=makeTerrainView(38.545,-121.7394,10,1000,1000),roads=rasterizeRoads(normalizeRoads({elements:[way(1,'residential',[[.6,0],[.6,1]],view)]}),view),x0=Math.floor(.6*GRID);
 const broken=applyFuelBreaks(cover(),roads),fuel=makeSpatialFuel(broken),i=Math.floor(GRID/2)*GRID+x0,cell=fuel.getCell(i,w,0,65,12);
 assert.ok(cell.paved>0&&cell.paved<.5&&cell.initialDensity<makeSpatialFuel(applyFuelBreaks(cover())).getCell(i,w,0,65,12).initialDensity);
 assert.ok(burnedEast(buildArrivalTimes(w,65,12,{x:.3,y:.5},null,view,1,broken.burnable,fuel),x0)>0);
});
test('longer run lengths keep spreading past three hours',()=>{
 const big=makeTerrainView(38.545,-121.7394,40,1000,1000),c=cover(),f=makeSpatialFuel(applyFuelBreaks(c));
 const short=buildArrivalTimes(w,65,12,{x:.5,y:.5},null,big,1,c.burnable,f),long=buildArrivalTimes(w,65,12,{x:.5,y:.5},null,big,1,c.burnable,f,720);
 const count=a=>a.filter(Number.isFinite).length;assert.ok(count(long)>count(short)*2);assert.ok(short.every(v=>!Number.isFinite(v)||v<=MAX_MINUTES));
 assert.throws(()=>buildArrivalTimes(w,65,12,{x:.5,y:.5},null,big,1,null,null,1e9));
});
test('road endpoint validates the footprint and queries only the fixed Overpass highway filter',async()=>{
 assert.equal((await roadsEndpoint(new Request('https://t/api/roads',{method:'POST',body:JSON.stringify({lat:38,lon:-121,spanKm:50,aspect:1})}))).status,400);
 let body;resetOverpassCooldown();const fetcher=async(url,options)=>{assert.equal(url,OVERPASS_ENDPOINTS[0]);body=decodeURIComponent(options.body);return Response.json({elements:[]});};
 const r=await roadsEndpoint(new Request('https://t/api/roads',{method:'POST',body:JSON.stringify({lat:38.545,lon:-121.7394,spanKm:3,aspect:1})}),fetcher);
 assert.equal(r.status,200);assert.match(body,/highway"~"\^\(motorway\|/);assert.deepEqual((await r.json()).features,[]);
});
test('Overpass queries fall back to another server when one refuses automated requests',async()=>{
 resetOverpassCooldown();const urls=[];
 const fetcher=async url=>{urls.push(url);return url===OVERPASS_ENDPOINTS[0]?new Response('<html>Automated access not allowed</html>',{status:200,headers:{'Content-Type':'text/html'}}):Response.json({elements:[{type:'way',id:1,tags:{highway:'primary'},geometry:[{lat:38.5,lon:-121.7},{lat:38.51,lon:-121.7}]}]});};
 const read=async r=>JSON.parse(await r.text());
 const data=await overpassQuery('[out:json];way(1);out geom;',{fetcher,read});
 assert.equal(data.elements.length,1);assert.deepEqual(urls,OVERPASS_ENDPOINTS.slice(0,2));
 urls.length=0;await overpassQuery('[out:json];way(1);out geom;',{fetcher,read});assert.deepEqual(urls,[OVERPASS_ENDPOINTS[1]]);
 resetOverpassCooldown();await assert.rejects(overpassQuery('x',{fetcher:async()=>new Response('no',{status:429}),read:async r=>{if(!r.ok)throw new Error('refused');}}));
 resetOverpassCooldown();
});
test('a slow Overpass server is not skipped, and one query kind does not block another',async()=>{
 resetOverpassCooldown();const read=async r=>JSON.parse(await r.text());let slow=true;
 const fetcher=async url=>{if(url===OVERPASS_ENDPOINTS[1]&&slow){const e=new Error('timed out');e.name='TimeoutError';throw e;}return url===OVERPASS_ENDPOINTS[1]?Response.json({elements:[]}):new Response('busy',{status:502});};
 await assert.rejects(overpassQuery('x',{fetcher,read,kind:'buildings'}));
 slow=false;const urls=[];const spy=async(url,o)=>{urls.push(url);return fetcher(url,o);};
 assert.deepEqual((await overpassQuery('x',{fetcher:spy,read,kind:'roads'})).elements,[]);assert.deepEqual(urls,OVERPASS_ENDPOINTS.slice(0,2));
 urls.length=0;assert.deepEqual((await overpassQuery('x',{fetcher:spy,read,kind:'buildings'})).elements,[]);assert.deepEqual(urls,[OVERPASS_ENDPOINTS[1]]);
 resetOverpassCooldown();
});
