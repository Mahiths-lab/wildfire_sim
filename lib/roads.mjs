import {GRID} from './fire-model.mjs';
import {pointInView} from './simulation-camera.mjs';

export const ROAD_SOURCE={name:'OpenStreetMap contributors',url:'https://www.openstreetmap.org/copyright',license:'ODbL'};
// Assumed paved width (m, carriageway plus shoulders) per OSM highway class. Roads
// are non-fuel: pavement does not burn, so a cell's road share removes its fuel.
export const ROAD_WIDTH_M=Object.freeze({motorway:26,trunk:20,primary:15,secondary:12,tertiary:10,motorway_link:8,trunk_link:8,primary_link:8,secondary_link:8,tertiary_link:8,unclassified:7,residential:8,living_street:6,service:5});
export const ROAD_QUERY_CLASSES=Object.keys(ROAD_WIDTH_M);
// A cell whose area is mostly pavement cannot carry fire at all.
export const ROAD_BREAK_FRACTION=.5;

export function normalizeRoads(data){
 if(!data||data.remark||!Array.isArray(data.elements)||data.elements.length>30000)throw new Error('Road network unavailable or query incomplete.');
 const features=[];
 for(const item of data.elements){
  const kind=item.tags?.highway;if(item.type!=='way'||!ROAD_WIDTH_M[kind])continue;
  const points=item.geometry;
  if(!Array.isArray(points)||points.length<2||points.length>5000||points.some(p=>!Number.isFinite(p.lat)||!Number.isFinite(p.lon)||Math.abs(p.lat)>85||Math.abs(p.lon)>180))continue;
  const lanes=Number(item.tags.lanes),width=Number.isFinite(lanes)&&lanes>0&&lanes<=12?Math.max(ROAD_WIDTH_M[kind],lanes*3.5+2):ROAD_WIDTH_M[kind];
  features.push({id:item.id,kind,widthM:width,coordinates:points.map(p=>[p.lon,p.lat])});
 }
 return {source:ROAD_SOURCE,features,retrievedAt:Date.now(),note:'OSM highway ways with assumed paved widths. Tracks, paths and unmapped roads are absent.'};
}
// Length of segment a→b inside the unit cell [x,x+1]×[y,y+1] (Liang–Barsky clip).
function clippedLength(ax,ay,bx,by,x,y){
 let t0=0,t1=1;const dx=bx-ax,dy=by-ay;
 for(const [p,q] of [[-dx,ax-x],[dx,x+1-ax],[-dy,ay-y],[dy,y+1-ay]]){
  if(p===0){if(q<0)return 0;continue;}
  const r=q/p;if(p<0){if(r>t1)return 0;if(r>t0)t0=r;}else{if(r<t0)return 0;if(r<t1)t1=r;}
 }
 return t1>t0?(t1-t0):0;
}
// Fraction of each simulation cell covered by road pavement (length × width / area).
export function rasterizeRoads(bundle,view){
 const fractions=new Float32Array(GRID*GRID),cellW=view.widthMeters/GRID,cellH=view.heightMeters/GRID;
 for(const feature of bundle.features){
  const pts=feature.coordinates.map(([lon,lat])=>{const p=pointInView(view,{lat,lon});return [p.x*GRID,p.y*GRID];});
  for(let k=1;k<pts.length;k++){
   const [ax,ay]=pts[k-1],[bx,by]=pts[k],meters=Math.hypot((bx-ax)*cellW,(by-ay)*cellH);if(!meters)continue;
   const minX=Math.max(0,Math.floor(Math.min(ax,bx))),maxX=Math.min(GRID-1,Math.floor(Math.max(ax,bx))),minY=Math.max(0,Math.floor(Math.min(ay,by))),maxY=Math.min(GRID-1,Math.floor(Math.max(ay,by)));
   for(let y=minY;y<=maxY;y++)for(let x=minX;x<=maxX;x++){
    const share=clippedLength(ax,ay,bx,by,x,y);if(!share)continue;const i=y*GRID+x;
    fractions[i]=Math.min(1,fractions[i]+share*meters*feature.widthM/(cellW*cellH));
   }
  }
 }
 return {fractions,bundle,viewId:view.id};
}
