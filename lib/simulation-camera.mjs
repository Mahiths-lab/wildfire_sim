import {worldPoint,locationAt} from './terrain-geo.mjs';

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
