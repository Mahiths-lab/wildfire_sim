export const EARTH_CIRCUMFERENCE = 40075016.68557849;
export const MIN_SPAN_KM = 2;
export const MAX_SPAN_KM = 80;
const radians=d=>d*Math.PI/180;
const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
export function worldPoint(lat,lon){
 if(!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>85||Math.abs(lon)>180)throw new Error('Terrain is available between 85°S and 85°N.');
 return {x:(lon+180)/360,y:(1-Math.asinh(Math.tan(radians(lat)))/Math.PI)/2};
}
export function locationAt(view,x,y){
 const wx=view.left+x*view.worldWidth,wy=view.top+y*view.worldHeight;
 return {lat:Math.atan(Math.sinh(Math.PI*(1-2*wy)))*180/Math.PI,lon:((wx*360%360)+360)%360-180};
}
// Zoom around the selected ignition, keeping both its map position and coordinates.
export function resizeTerrainCenter(view,ignition,spanKm){
 if(![ignition.x,ignition.y,spanKm].every(Number.isFinite)||spanKm<MIN_SPAN_KM||spanKm>MAX_SPAN_KM)throw new Error('Invalid terrain resize.');
 const point=locationAt(view,ignition.x,ignition.y),anchor=worldPoint(point.lat,point.lon);
 const aspect=view.worldHeight/view.worldWidth;
 let lat=view.lat,lon=view.lon;
 for(let i=0;i<16;i++){
  const worldWidth=spanKm*1000/(EARTH_CIRCUMFERENCE*Math.cos(radians(lat)));
  const x=anchor.x+(.5-ignition.x)*worldWidth,y=anchor.y+(.5-ignition.y)*worldWidth*aspect;
  lat=Math.atan(Math.sinh(Math.PI*(1-2*y)))*180/Math.PI;lon=((x*360%360)+360)%360-180;
 }
 makeTerrainView(lat,lon,spanKm,1,aspect);
 return {lat,lon};
}
// The map follows a drag; its geographic center moves in the opposite direction.
export function panTerrainCenter(view,deltaX,deltaY,pixelWidth,pixelHeight){
 if(![deltaX,deltaY,pixelWidth,pixelHeight].every(Number.isFinite)||pixelWidth<=0||pixelHeight<=0)throw new Error('Invalid terrain drag.');
 const next=locationAt(view,.5-deltaX/pixelWidth,.5-deltaY/pixelHeight);
 let lat=clamp(next.lat,-85,85);
 try{makeTerrainView(lat,next.lon,view.spanKm,pixelWidth,pixelHeight);}catch{
  // Keep the entire viewport inside the supported Mercator area near the poles.
  let valid=view.lat,invalid=lat;
  for(let i=0;i<32;i++){const middle=(valid+invalid)/2;try{makeTerrainView(middle,next.lon,view.spanKm,pixelWidth,pixelHeight);valid=middle;}catch{invalid=middle;}}
  lat=valid;
 }
 return {lat,lon:next.lon};
}
export function makeTerrainView(lat,lon,spanKm,pixelWidth,pixelHeight){
 const center=worldPoint(lat,lon);
 if(!Number.isFinite(spanKm)||spanKm<MIN_SPAN_KM||spanKm>MAX_SPAN_KM||pixelWidth<=0||pixelHeight<=0)throw new Error('Invalid terrain area.');
 const widthMeters=spanKm*1000,heightMeters=widthMeters*pixelHeight/pixelWidth;
 const worldWidth=widthMeters/(EARTH_CIRCUMFERENCE*Math.cos(radians(lat))),worldHeight=worldWidth*pixelHeight/pixelWidth;
 const view={lat,lon,left:center.x-worldWidth/2,top:center.y-worldHeight/2,worldWidth,worldHeight,widthMeters,heightMeters,spanKm};
 if(view.top<0||view.top+worldHeight>1)throw new Error('This terrain area extends beyond the available map.');
 const demZoom=clamp(Math.ceil(Math.log2(1/worldWidth)),7,14);
 const mapZoom=clamp(Math.round(Math.log2(pixelWidth/(256*worldWidth))),7,16);
 return {...view,demZoom,mapZoom,id:[lat.toFixed(5),lon.toFixed(5),spanKm.toFixed(3),Math.round(pixelWidth),Math.round(pixelHeight)].join(':')};
}
// The view grown by `pad` viewport widths/heights on every side. Map tiles in this
// ring are preloaded so panning reveals imagery instead of blank background.
export function paddedView(view,pad){
 if(!Number.isFinite(pad)||pad<0||pad>2)throw new Error('Invalid map padding.');
 return {...view,left:view.left-view.worldWidth*pad,top:view.top-view.worldHeight*pad,worldWidth:view.worldWidth*(1+2*pad),worldHeight:view.worldHeight*(1+2*pad)};
}
export function terrainTiles(view,zoom,maxTiles=96){
 const n=2**zoom,tiles=[];
 const minX=Math.floor(view.left*n),maxX=Math.floor((view.left+view.worldWidth)*n-1e-9),minY=Math.max(0,Math.floor(view.top*n)),maxY=Math.min(n-1,Math.floor((view.top+view.worldHeight)*n-1e-9));
 for(let row=minY;row<=maxY;row++)for(let column=minX;column<=maxX;column++)tiles.push({z:zoom,x:((column%n)+n)%n,y:row,column,row});
 if(tiles.length>maxTiles)throw new Error('Terrain viewport is too large to load safely.');
 return tiles;
}
export const decodeTerrarium=(r,g,b)=>r*256+g+b/256-32768;
export function zoomTerrainSpan(spanKm,deltaY,pinch=false){return clamp(spanKm*Math.exp(clamp(deltaY,-100,100)*(pinch?.01:.002)),MIN_SPAN_KM,MAX_SPAN_KM);}
export function elevationAt(terrain,x,y){
 if(!terrain?.elevations)return null;
 const n=terrain.grid,gx=clamp(x*n-.5,0,n-1),gy=clamp(y*n-.5,0,n-1),ix=Math.min(n-2,Math.floor(gx)),iy=Math.min(n-2,Math.floor(gy)),fx=gx-ix,fy=gy-iy,a=terrain.elevations;
 return a[iy*n+ix]*(1-fx)*(1-fy)+a[iy*n+ix+1]*fx*(1-fy)+a[(iy+1)*n+ix]*(1-fx)*fy+a[(iy+1)*n+ix+1]*fx*fy;
}
export function terrainSummary(terrain,ignition){
 if(!terrain?.elevations)return null;
 const elevation=elevationAt(terrain,ignition.x,ignition.y),slopes={};
 for(const [name,dx,dy] of [['N',0,-1],['NE',1,-1],['E',1,0],['SE',1,1],['S',0,1],['SW',-1,1],['W',-1,0],['NW',-1,-1]]){
  const x=clamp(ignition.x+dx/terrain.grid,0,1),y=clamp(ignition.y+dy/terrain.grid,0,1),distance=Math.hypot((x-ignition.x)*terrain.widthMeters,(y-ignition.y)*terrain.heightMeters);
  slopes[name]=distance?Math.round((elevationAt(terrain,x,y)-elevation)/distance*1000)/10:0;
 }
 return {source:'Mapzen Terrain Tiles on AWS; USGS and other open elevation sources',width_km:terrain.widthMeters/1000,height_km:terrain.heightMeters/1000,min_elevation_m:Math.round(terrain.minElevation*10)/10,max_elevation_m:Math.round(terrain.maxElevation*10)/10,ignition_elevation_m:Math.round(elevation*10)/10,ignition_location:locationAt(terrain,ignition.x,ignition.y),slope_percent_from_ignition:slopes,elevation_sample_spacing_m:Math.max(terrain.widthMeters,terrain.heightMeters)/terrain.grid};
}
