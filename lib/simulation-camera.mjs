import {worldPoint,locationAt,makeTerrainView,MAX_SPAN_KM} from './terrain-geo.mjs';

export function pointInView(view,point){
 const world=worldPoint(point.lat,point.lon),center=view.left+view.worldWidth/2;
 const x=world.x+Math.round(center-world.x);
 return {x:(x-view.left)/view.worldWidth,y:(world.y-view.top)/view.worldHeight};
}
export function movePointBetweenViews(from,to,point){return pointInView(to,locationAt(from,point.x,point.y));}
export function viewRectangle(source,camera,width,height){
 const center=source.left+source.worldWidth/2,offset=Math.round(camera.left+camera.worldWidth/2-center);
 return {x:(source.left+offset-camera.left)/camera.worldWidth*width,y:(source.top-camera.top)/camera.worldHeight*height,
  width:source.worldWidth/camera.worldWidth*width,height:source.worldHeight/camera.worldHeight*height};
}

// Grid-cell bounding box of every cell that burns within the run, and whether
// the fire reached the outer ring of the simulation grid.
export function burnedBounds(arrivals,grid){
 let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
 for(let i=0;i<arrivals.length;i++)if(Number.isFinite(arrivals[i])){const x=i%grid,y=(i-x)/grid;if(x<minX)minX=x;if(x>maxX)maxX=x;if(y<minY)minY=y;if(y>maxY)maxY=y;}
 if(minX===Infinity)return null;
 return {minX,minY,maxX,maxY,touchesEdge:minX===0||minY===0||maxX===grid-1||maxY===grid-1};
}
// A larger simulation footprint centered on the burned area, so a fire that
// reaches the edge of the domain keeps spreading instead of being clipped.
// Returns null when the fire is inside the domain or the domain is already maximal.
export function expandSimulationView(view,arrivals,grid,factor=2){
 const box=burnedBounds(arrivals,grid);if(!box?.touchesEdge||view.spanKm>=MAX_SPAN_KM)return null;
 const center=locationAt(view,(box.minX+box.maxX+1)/2/grid,(box.minY+box.maxY+1)/2/grid),spanKm=Math.min(MAX_SPAN_KM,view.spanKm*factor);
 try{return makeTerrainView(center.lat,center.lon,spanKm,1000,1000*view.heightMeters/view.widthMeters);}catch{return null;}
}
