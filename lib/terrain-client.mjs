import {terrainTiles,decodeTerrarium,paddedView} from './terrain-geo.mjs';
import {GRID} from './fire-model.mjs';
const cache=new Map(),MAX_TILES=600,MAX_PRELOAD_TILES=200;
export const MAP_PRELOAD_PAD=.5;
async function tile(kind,t,signal){
 const key=`${kind}/${t.z}/${t.x}/${t.y}`;
 if(cache.has(key)){const entry=cache.get(key);cache.delete(key);cache.set(key,entry);return {...t,...entry};}
 const response=await fetch(`/api/terrain/${key}`,{signal});
 if(!response.ok)throw new Error(kind==='dem'?'Could not load real elevation data.':'Could not load the USGS basemap.');
 const bitmap=await createImageBitmap(await response.blob(),{colorSpaceConversion:'none',premultiplyAlpha:'none'});
 if(bitmap.width!==256||bitmap.height!==256){bitmap.close();throw new Error('Unexpected terrain tile dimensions.');}
 const entry={bitmap};
 if(kind==='labels'){const canvas=document.createElement('canvas');canvas.width=256;canvas.height=256;const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(bitmap,0,0);const image=ctx.getImageData(0,0,256,256);uniformLabelColors(image.data);ctx.putImageData(image,0,0);bitmap.close();entry.bitmap=canvas;entry.bitmap.close=()=>{};}
 if(kind==='dem'){const canvas=document.createElement('canvas');canvas.width=256;canvas.height=256;const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(bitmap,0,0);entry.pixels=ctx.getImageData(0,0,256,256).data;}
 cache.set(key,entry);while(cache.size>MAX_TILES){const oldest=cache.keys().next().value;cache.get(oldest).bitmap.close();cache.delete(oldest);}
 return {...t,...entry};
}
// The Esri reference layer writes place names in several colors (towns, cities, counties,
// states). Every label pixel is mapped onto one white-on-dark scale by its brightness, so
// all names share one color: light letter fills become white, dark halos stay dark.
export function uniformLabelColors(data){
 for(let i=0;i<data.length;i+=4){
  if(!data[i+3])continue;
  const lum=.2126*data[i]+.7152*data[i+1]+.0722*data[i+2],v=Math.round(255*Math.max(0,Math.min(1,(lum-60)/90)));
  data[i]=v;data[i+1]=v;data[i+2]=v;
 }
 return data;
}
// Satellite imagery has no place names, so a transparent Esri reference layer
// (city/town names and boundaries) is drawn over it. Labels are best-effort.
async function labelTiles(tiles,signal){
 const settled=await Promise.allSettled(tiles.map(t=>tile('labels',t,signal)));
 return settled.filter(r=>r.status==='fulfilled').map(r=>({...r.value,overlay:true}));
}
export async function loadBasemap(view,signal,style='map'){
 const tiles=terrainTiles(view,view.mapZoom),base=await Promise.all(tiles.map(t=>tile(style==='satellite'?'satellite':'map',t,signal)));
 return style==='satellite'?[...base,...await labelTiles(tiles,signal)]:base;
}
// Best-effort ring around the viewport: missing ring tiles never fail the visible map.
export async function preloadBasemap(view,signal,style='map',pad=MAP_PRELOAD_PAD){
 // Shrink the ring on very large screens so preloading stays within the tile cache.
 let tiles=[];for(let p=pad;p>=.1;p/=2){try{tiles=terrainTiles(paddedView(view,p),view.mapZoom,MAX_PRELOAD_TILES);break;}catch{}}
 const settled=await Promise.allSettled(tiles.map(t=>tile(style==='satellite'?'satellite':'map',t,signal)));
 const labels=style==='satellite'?await labelTiles(tiles,signal):[];
 if(signal?.aborted)throw new DOMException('Aborted','AbortError');
 return [...settled.filter(r=>r.status==='fulfilled').map(r=>r.value),...labels];
}
export async function loadElevation(view,signal){
 const tiles=await Promise.all(terrainTiles(view,view.demZoom).map(t=>tile('dem',t,signal))),lookup=new Map(tiles.map(t=>[`${t.column}:${t.row}`,t]));
 const n=2**view.demZoom,heights=new Float32Array(GRID*GRID);let min=Infinity,max=-Infinity;
 function pixel(worldX,worldY){const tx=Math.floor(worldX/256),ty=Math.floor(worldY/256),tile=lookup.get(`${tx}:${ty}`);if(!tile)throw new Error('Missing elevation coverage.');const ix=((worldX%256)+256)%256,iy=((worldY%256)+256)%256,j=(iy*256+ix)*4;if(tile.pixels[j+3]===0)throw new Error('Missing elevation sample.');return decodeTerrarium(tile.pixels[j],tile.pixels[j+1],tile.pixels[j+2]);}
 for(let y=0;y<GRID;y++)for(let x=0;x<GRID;x++){
  // Sample cell centers in the same Web Mercator footprint as the visible map.
  const px=(view.left+(x+.5)/GRID*view.worldWidth)*n*256-.5,py=(view.top+(y+.5)/GRID*view.worldHeight)*n*256-.5,ix=Math.floor(px),iy=Math.floor(py),fx=px-ix,fy=py-iy;
  const h=pixel(ix,iy)*(1-fx)*(1-fy)+pixel(ix+1,iy)*fx*(1-fy)+pixel(ix,iy+1)*(1-fx)*fy+pixel(ix+1,iy+1)*fx*fy;
  if(!Number.isFinite(h)||h< -12000||h>10000)throw new Error('Invalid elevation sample.');heights[y*GRID+x]=h;min=Math.min(min,h);max=Math.max(max,h);
 }
 return {...view,grid:GRID,elevations:heights,minElevation:min,maxElevation:max,source:'Mapzen Terrain Tiles on AWS',loadedAt:Date.now()};
}
export function paintBasemap(ctx,tiles,view,width,height,dark){
 ctx.save();ctx.filter=dark?'brightness(.7) saturate(.75)':'none';
 for(const t of tiles){if(t.overlay)continue;const n=2**t.z,dx=(t.column/n-view.left)/view.worldWidth*width,dy=(t.row/n-view.top)/view.worldHeight*height,w=width/(n*view.worldWidth),h=height/(n*view.worldHeight);ctx.drawImage(t.bitmap,dx,dy,w+.5,h+.5);}
 ctx.restore();
 // Labels are drawn after the dark-mode filter so names stay legible.
 for(const t of tiles){if(!t.overlay)continue;const n=2**t.z,dx=(t.column/n-view.left)/view.worldWidth*width,dy=(t.row/n-view.top)/view.worldHeight*height,w=width/(n*view.worldWidth),h=height/(n*view.worldHeight);ctx.drawImage(t.bitmap,dx,dy,w+.5,h+.5);}
}
export function makeHillshade(terrain,dark){
 const n=terrain.grid,canvas=document.createElement('canvas');canvas.width=n;canvas.height=n;const ctx=canvas.getContext('2d'),image=ctx.createImageData(n,n),e=terrain.elevations,dx=terrain.widthMeters/n,dy=terrain.heightMeters/n;
 for(let y=0;y<n;y++)for(let x=0;x<n;x++){
  const left=e[y*n+Math.max(0,x-1)],right=e[y*n+Math.min(n-1,x+1)],top=e[Math.max(0,y-1)*n+x],bottom=e[Math.min(n-1,y+1)*n+x],gx=(right-left)/(dx*(x===0||x===n-1?1:2)),gy=(bottom-top)/(dy*(y===0||y===n-1?1:2));
  const illumination=(.577*gx+.577*gy+.577)/Math.sqrt(1+gx*gx+gy*gy),strength=Math.min(1,Math.abs(illumination-.577)*3.5),j=(y*n+x)*4;
  const value=illumination>.577?(dark?180:255):(dark?0:35);image.data[j]=value;image.data[j+1]=value;image.data[j+2]=value;image.data[j+3]=Math.round(strength*120);
 }
 ctx.putImageData(image,0,0);return canvas;
}
