import test from 'node:test';
import assert from 'node:assert/strict';
import {GRID,makeDemoWeather,buildArrivalTimes} from '../lib/fire-model.mjs';
import {makeTerrainView,locationAt,panTerrainCenter,resizeTerrainCenter} from '../lib/terrain-geo.mjs';
import {movePointBetweenViews,viewRectangle,expandSimulationView,burnedBounds} from '../lib/simulation-camera.mjs';
import {makeSpatialFuel,fuelCellAt,neuralFuelProfile,spatialFuelState} from '../lib/spatial-fuel.mjs';
import {normalizeBuildings,rasterizeBuildings} from '../lib/buildings.mjs';
import {buildingsEndpoint,microsoftBuildings} from '../lib/building-service.mjs';
import {fetchBuildingsWithRetry} from '../lib/building-client.mjs';
const cover=code=>({classes:new Uint8Array(GRID*GRID).fill(code),burnable:new Uint8Array(GRID*GRID).fill(code===11?0:1)});

test('camera zoom/pan and resizing preserve geographic ignition and original simulation arrays',()=>{
 const source=makeTerrainView(38.545,-121.7394,10,700,360),ignition={x:.23,y:.37},origin=locationAt(source,ignition.x,ignition.y),arrivals=buildArrivalTimes(makeDemoWeather(),65,12,ignition,null,source);
 const bytes=arrivals.slice();const center=resizeTerrainCenter(source,ignition,4),zoom=makeTerrainView(center.lat,center.lon,4,700,360);
 const anchor=movePointBetweenViews(source,zoom,ignition);assert.ok(Math.abs(anchor.x-ignition.x)<1e-8&&Math.abs(anchor.y-ignition.y)<1e-8);
 const moved=panTerrainCenter(zoom,175,90,700,360),camera=makeTerrainView(moved.lat,moved.lon,4,700,360),p=movePointBetweenViews(source,camera,ignition),after=locationAt(camera,p.x,p.y);
 assert.ok(Math.abs(after.lon-origin.lon)<1e-8&&Math.abs(after.lat-origin.lat)<1e-8);assert.deepEqual(arrivals,bytes);
 assert.ok(Math.abs(viewRectangle(source,zoom,700,360).width-1750)<1);
});
test('geographic overlay wraps at date line without crossing the screen',()=>{
 const a=makeTerrainView(35,179.99,10,700,360),b=makeTerrainView(35,-179.99,10,700,360),rect=viewRectangle(a,b,700,360);
 assert.ok(Math.abs(rect.x)<700);const p=movePointBetweenViews(a,b,{x:.5,y:.5});assert.ok(Math.abs(p.x)<2);
});
test('trained neural profile responds to real weather inputs and distinguishes trees and structures',()=>{
 const w=makeDemoWeather().current,dry=neuralFuelProfile('tree',{...w,humidity:10}),wet=neuralFuelProfile('tree',{...w,humidity:90});
 assert.ok(wet.equilibrium>dry.equilibrium+10);
 const house=neuralFuelProfile('structure_unknown',w);assert.ok(house.residence>dry.residence*1.5);assert.ok(house.spread<dry.spread);
});
test('cell fuel depletes, heat dries dead fuel, and scrub/tree/grass states differ',()=>{
 const w=makeDemoWeather(),tree=makeSpatialFuel(cover(42)),grass=makeSpatialFuel(cover(71));
 const a=fuelCellAt(tree,0,w,10,65,12,0),b=fuelCellAt(tree,0,w,30,65,12,0),c=fuelCellAt(grass,0,w,30,65,12,0);
 assert.ok(b.density<a.density&&b.moisture<a.moisture);assert.ok(c.density<b.density);assert.ok(b.density>=0);
 const arrivals=new Float32Array(GRID*GRID).fill(Infinity);arrivals[0]=0;const state=spatialFuelState(tree,arrivals,w,30,65,12);assert.equal(state.activeCells,1);assert.ok(state.frontDensity<80);
});
test('spatial fuel changes actual arrivals and never overrides water barriers',()=>{
 const w=makeDemoWeather(),grass=cover(71),tree=cover(42),terrain={widthMeters:2000,heightMeters:2000},start={x:.5,y:.5};
 const g=buildArrivalTimes(w,65,12,start,null,terrain,1,grass.burnable,makeSpatialFuel(grass));
 const t=buildArrivalTimes(w,65,12,start,null,terrain,1,tree.burnable,makeSpatialFuel(tree));const c=(GRID-1)/2*(GRID+1);assert.notEqual(g[c+2],t[c+2]);
 const water=cover(11),a=buildArrivalTimes(w,65,12,start,null,terrain,1,water.burnable,makeSpatialFuel(water));assert.ok(a.every(v=>v===Infinity));
});
test('building footprint subcell area is preserved even when no cell center is inside',()=>{
 const view=makeTerrainView(38.545,-121.7394,2,500,500),point=(x,y)=>locationAt(view,x/GRID,y/GRID),corners=[[10.1,10.1],[10.3,10.1],[10.3,10.3],[10.1,10.3],[10.1,10.1]];
 const bundle=normalizeBuildings({elements:[{type:'way',id:123,tags:{building:'house','building:material':'wood'},geometry:corners.map(([x,y])=>point(x,y))}]});
 const raster=rasterizeBuildings(bundle,view);assert.ok(Math.abs(raster.fractions[10*GRID+10]-.04)<.0001);assert.equal(raster.materials[10*GRID+10],1);
 assert.throws(()=>normalizeBuildings({remark:'timeout',elements:[]}));assert.equal(normalizeBuildings({elements:[{type:'way',tags:{building:'yes'},geometry:[{lat:NaN,lon:1}]}]}).features.length,0);
});
test('building endpoint limits footprint, validates provider response and caches result',async()=>{
 assert.equal((await buildingsEndpoint(new Request('https://test/api/buildings',{method:'POST',body:JSON.stringify({lat:38,lon:-121,spanKm:80,aspect:1})}))).status,400);
 let calls=0;const fetcher=async(url,options)=>{calls++;assert.equal(url,'https://overpass-api.de/api/interpreter');assert.ok(options.body.includes('10001'));return Response.json({elements:[]});};
 const request=()=>new Request('https://test/api/buildings',{method:'POST',body:JSON.stringify({lat:38.545,lon:-121.7394,spanKm:2,aspect:1})});
 assert.equal((await buildingsEndpoint(request(),fetcher)).status,200);assert.equal((await buildingsEndpoint(request(),fetcher)).status,200);assert.equal(calls,1);
});
test('obsolete building requests abort before accessing the provider',async()=>{
 const controller=new AbortController();controller.abort();await assert.rejects(()=>fetchBuildingsWithRetry({},controller.signal),{name:'AbortError'});
});
test('Microsoft fallback preserves unknown materials and explicit source attribution',async()=>{
 const view=makeTerrainView(38.55,-121.74,2.4,700,360);
 const result=await microsoftBuildings(view,async url=>{assert.ok(url.startsWith('https://services.arcgis.com/P3ePLMYs2RVChkJx/'));return Response.json({features:[{properties:{OBJECTID:1},geometry:{type:'Polygon',coordinates:[[[-121.74,38.55],[-121.739,38.55],[-121.739,38.551],[-121.74,38.55]]]}}]});});
 assert.equal(result.features[0].material,'unknown');assert.match(result.source.name,/Microsoft/);assert.match(result.note,/historical/);
});
test('fire crosses between developed (urban) and forest cells in both directions',()=>{
 // West half forest, east half developed with mapped houses; the reverse layout checks the other direction.
 const w={...makeDemoWeather(),hours:[]},terrain={widthMeters:3000,heightMeters:3000},east=Math.floor(GRID/2);
 w.current={...w.current,windDegree:270};
 const layout=(left,right)=>{const classes=new Uint8Array(GRID*GRID),burnable=new Uint8Array(GRID*GRID).fill(1),buildings={fractions:new Float32Array(GRID*GRID),materials:new Uint8Array(GRID*GRID)};
  for(let i=0;i<classes.length;i++){classes[i]=i%GRID<east?left:right;if(classes[i]===22)buildings.fractions[i]=.2;}
  return makeSpatialFuel({classes,burnable},buildings,w);};
 const burned=(arrivals,side)=>{let n=0;for(let i=0;i<arrivals.length;i++)if(arrivals[i]<=180&&(side==='east'?i%GRID>=east:i%GRID<east))n++;return n;};
 const start={x:.3,y:.5};
 for(const [from,to] of [[42,22],[22,42]]){
  const fuel=layout(from,to),arrivals=buildArrivalTimes(w,65,12,start,null,terrain,1,fuel.burnable,fuel);
  const reference=layout(from,from),uniform=buildArrivalTimes(w,65,12,start,null,terrain,1,reference.burnable,reference);
  assert.ok(burned(arrivals,'east')>burned(uniform,'east')*.3,`fire from ${from} must carry into ${to}`);
 }
 // Developed land is slower than forest, but not an implicit fire break.
 const town=layout(22,22),forest=layout(42,42);
 const t=buildArrivalTimes(w,65,12,start,null,terrain,1,town.burnable,town),f=buildArrivalTimes(w,65,12,start,null,terrain,1,forest.burnable,forest);
 assert.ok(burned(t,'west')<burned(f,'west')&&burned(t,'west')>burned(f,'west')*.2);
});
test('a fire that reaches the domain edge gets a larger domain instead of a hard border',()=>{
 const w={...makeDemoWeather(),hours:[]},small=makeTerrainView(38.545,-121.7394,2,700,360),ignition={x:.6,y:.5};
 const arrivals=buildArrivalTimes(w,65,12,ignition,null,small);assert.ok(burnedBounds(arrivals,GRID).touchesEdge);
 const big=expandSimulationView(small,arrivals,GRID);assert.ok(big&&Math.abs(big.spanKm-4)<1e-9);
 assert.ok(Math.abs(big.heightMeters/big.widthMeters-small.heightMeters/small.widthMeters)<1e-9);
 // Every burned cell of the clipped run lies inside the new domain.
 for(const corner of [[0,0],[1,0],[0,1],[1,1]]){const p=movePointBetweenViews(small,big,{x:corner[0],y:corner[1]});const box=burnedBounds(arrivals,GRID);
  if((corner[0]?box.maxX===GRID-1:box.minX===0)||(corner[1]?box.maxY===GRID-1:box.minY===0))assert.ok(p.x>=-1e-9&&p.x<=1+1e-9&&p.y>=-1e-9&&p.y<=1+1e-9);}
 const moved=movePointBetweenViews(small,big,ignition),again=buildArrivalTimes(w,65,12,moved,null,big);
 assert.ok(again.filter(Number.isFinite).length*4>arrivals.filter(Number.isFinite).length,'the larger domain carries the fire past the old edge');
 const quiet=new Float32Array(GRID*GRID).fill(Infinity);quiet[(GRID-1)/2*(GRID+1)]=0;assert.equal(expandSimulationView(small,quiet,GRID),null);
 assert.equal(expandSimulationView(makeTerrainView(38.545,-121.7394,80,700,360),arrivals,GRID),null);
});
