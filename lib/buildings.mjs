import {GRID} from './fire-model.mjs';
import {pointInView} from './simulation-camera.mjs';

export const BUILDING_SOURCE={name:'OpenStreetMap contributors',url:'https://www.openstreetmap.org/copyright',license:'ODbL'};
export function normalizeMicrosoftBuildings(data){
 if(data?.error||!Array.isArray(data?.features)||data.features.length>10000)throw new Error('Invalid Microsoft building response.');
 const features=[];let omitted=0;
 for(const f of data.features){
  const polygons=f.geometry?.type==='Polygon'?[f.geometry.coordinates]:f.geometry?.type==='MultiPolygon'?f.geometry.coordinates:[];
  for(const rings of polygons){
   // This renderer supports simple closed footprint ways. Do not silently fill holes.
   if(rings.length!==1){omitted++;continue;}const ring=rings[0];
   if(!Array.isArray(ring)||ring.length<4||ring.length>2000||ring.some(p=>p.length<2||!p.every(Number.isFinite)||Math.abs(p[0])>180||Math.abs(p[1])>85))throw new Error('Invalid building coordinates.');
   if(ring[0][0]!==ring.at(-1)[0]||ring[0][1]!==ring.at(-1)[1])throw new Error('Open building polygon.');
   features.push({id:'ms-'+f.properties.OBJECTID,material:'unknown',coordinates:ring});
  }
 }
 return {source:{name:'Microsoft US Building Footprints via Esri',url:'https://github.com/microsoft/USBuildingFootprints',license:'ODbL'},features,retrievedAt:Date.now(),note:`Computer-generated historical footprints; no material or ignition data. ${omitted} complex polygons omitted.`};
}
export function normalizeBuildings(data){
 if(!data||data.remark||!Array.isArray(data.elements)||data.elements.length>10000)throw new Error('Building footprints unavailable or query incomplete.');
 const features=[];
 for(const item of data.elements){
  if(item.type!=='way'||!item.tags?.building||item.tags.building==='no'||item.tags.building==='roof')continue;
  const points=item.geometry;
  if(!Array.isArray(points)||points.length<4||points.length>2000||points.some(p=>!Number.isFinite(p.lat)||!Number.isFinite(p.lon)||Math.abs(p.lat)>85||Math.abs(p.lon)>180))continue;
  if(points[0].lat!==points.at(-1).lat||points[0].lon!==points.at(-1).lon)continue;
  const material=String(item.tags['building:material']||'unknown').toLowerCase();
  features.push({id:item.id,material:material.includes('wood')||material.includes('timber')?'wood':/brick|concrete|stone/.test(material)?'masonry':'unknown',coordinates:points.map(p=>[p.lon,p.lat])});
 }
 return {source:BUILDING_SOURCE,features,retrievedAt:Date.now(),note:'Closed building ways only; relations and unmapped buildings may be absent. Material often unknown. No occupancy or ignition timing.'};
}
function clip(poly,axis,limit,greater){
 const out=[];if(!poly.length)return out;
 for(let i=0;i<poly.length;i++){
  const a=poly[i],b=poly[(i+1)%poly.length],ai=greater?a[axis]>=limit:a[axis]<=limit,bi=greater?b[axis]>=limit:b[axis]<=limit;
  if(ai)out.push(a);
  if(ai!==bi){const t=(limit-a[axis])/(b[axis]-a[axis]);out.push([a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])]);}
 }
 return out;
}
function area(poly){let a=0;for(let i=0;i<poly.length;i++){const p=poly[i],q=poly[(i+1)%poly.length];a+=p[0]*q[1]-p[1]*q[0];}return Math.abs(a)/2;}
export function rasterizeBuildings(bundle,view){
 const fractions=new Float32Array(GRID*GRID),materials=new Uint8Array(GRID*GRID),largest=new Float32Array(GRID*GRID);
 for(const feature of bundle.features){
  const poly=feature.coordinates.map(([lon,lat])=>{const p=pointInView(view,{lat,lon});return [p.x*GRID,p.y*GRID];});
  const minX=Math.max(0,Math.floor(Math.min(...poly.map(p=>p[0])))),maxX=Math.min(GRID-1,Math.floor(Math.max(...poly.map(p=>p[0]))));
  const minY=Math.max(0,Math.floor(Math.min(...poly.map(p=>p[1])))),maxY=Math.min(GRID-1,Math.floor(Math.max(...poly.map(p=>p[1]))));
  for(let y=minY;y<=maxY;y++)for(let x=minX;x<=maxX;x++){
   let clipped=poly;for(const [axis,limit,greater] of [[0,x,true],[0,x+1,false],[1,y,true],[1,y+1,false]])clipped=clip(clipped,axis,limit,greater);
   const coverage=Math.min(1,area(clipped)),i=y*GRID+x;fractions[i]=Math.min(1,fractions[i]+coverage);
   if(coverage>largest[i]){largest[i]=coverage;materials[i]=feature.material==='wood'?1:feature.material==='masonry'?2:0;}
  }
 }
 return {fractions,materials,bundle};
}
