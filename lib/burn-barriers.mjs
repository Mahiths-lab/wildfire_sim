import {GRID} from './fire-model.mjs';
import {LAND_COVER_CLASSES,LAND_COVER_SOURCE} from './fuel-assessment.mjs';
import {EARTH_CIRCUMFERENCE,makeTerrainView} from './terrain-geo.mjs';

export const EMPTY_BURN_MASK=new Uint8Array(GRID*GRID);
export function barrierView(input){
 const {lat,lon,spanKm,aspect}=input||{};
 if(![lat,lon,spanKm,aspect].every(Number.isFinite)||aspect<.1||aspect>4)throw new Error('Invalid land-cover footprint.');
 const view=makeTerrainView(lat,lon,spanKm,1000,1000*aspect);
 if(view.left<0||view.left+view.worldWidth>1)throw new Error('Land-cover footprints cannot cross the date line.');
 return view;
}
export function barrierDimensions(view){
 const scale=Math.max(30,view.widthMeters/1024,view.heightMeters/1024);
 return {width:Math.ceil(view.widthMeters/scale),height:Math.ceil(view.heightMeters/scale)};
}
export function barrierExportParameters(view,rasterId){
 const {width,height}=barrierDimensions(view),c=EARTH_CIRCUMFERENCE;
 const bbox=[(view.left-.5)*c,(.5-view.top-view.worldHeight)*c,(view.left+view.worldWidth-.5)*c,(.5-view.top)*c];
 return new URLSearchParams({f:'image',bbox:bbox.join(','),bboxSR:'3857',imageSR:'3857',size:`${width},${height}`,format:'png32',pixelType:'U8',adjustAspectRatio:'false',interpolation:'RSP_NearestNeighbor',
  mosaicRule:JSON.stringify({mosaicMethod:'esriMosaicLockRaster',lockRasterIds:[rasterId]}),
  renderingRule:JSON.stringify({rasterFunction:'Colormap',rasterFunctionArguments:{Colormap:[0,...Object.keys(LAND_COVER_CLASSES).map(Number),255].map(code=>[code,code,code,code])},variableName:'Raster'})});
}
// Exact class-code RGB encoding, not classification from basemap appearance.
export function decodeBurnBarriers(pixels,width,height,view,now=Date.now()){
 const expected=barrierDimensions(view);
 if(width!==expected.width||height!==expected.height||pixels.length!==width*height*4)throw new Error('Unexpected land-cover raster dimensions.');
 const classes=new Uint8Array(width*height);
 for(let i=0;i<classes.length;i++){
  const j=i*4,r=pixels[j],g=pixels[j+1],b=pixels[j+2],alpha=pixels[j+3];
  if(alpha===0)continue;
  if(alpha!==255||r!==g||r!==b||(!LAND_COVER_CLASSES[r]&&r!==0&&r!==255))throw new Error('Invalid land-cover class encoding.');
  if(r===0||r===255)continue;
  classes[i]=r;
 }
 const burnable=new Uint8Array(GRID*GRID),kinds=new Uint8Array(GRID*GRID),cellClasses=new Uint8Array(GRID*GRID),waterFractions=new Float32Array(GRID*GRID);let waterCells=0,iceCells=0,unknownCells=0;
 for(let y=0;y<GRID;y++)for(let x=0;x<GRID;x++){
  let waterPixels=0,pixelCount=0,ice=false,unknown=false;const counts=new Map();
  for(let py=Math.floor(y*height/GRID);py<Math.ceil((y+1)*height/GRID);py++)for(let px=Math.floor(x*width/GRID);px<Math.ceil((x+1)*width/GRID);px++){
   const code=classes[py*width+px];pixelCount++;if(code===11)waterPixels++;ice ||= code===12;unknown ||= code===0;
   if(code!==11)counts.set(code,(counts.get(code)||0)+1);
  }
  // A cell is a water barrier only when water covers at least half of it. On long
  // runs a cell spans hundreds of metres, and blocking it for one farm-pond or canal
  // pixel left unburned holes all over the fire. Smaller water shares stay burnable
  // and remove fuel in proportion (see spatial-fuel), like partial road pavement.
  const i=y*GRID+x,waterShare=pixelCount?waterPixels/pixelCount:0,water=waterShare>=.5;
  kinds[i]=water?2:ice?3:unknown?0:1;burnable[i]=kinds[i]===1?1:0;
  waterFractions[i]=water?1:waterShare;
  // The fuel class of a partly wet cell is its dominant land class, never water.
  cellClasses[i]=water?11:ice?12:unknown?0:[...counts].sort((a,b)=>b[1]-a[1])[0][0];
  if(water)waterCells++;else if(ice)iceCells++;else if(unknown)unknownCells++;
 }
 return {id:view.id,burnable,kinds,classes:cellClasses,waterFractions,waterCells,iceCells,unknownCells,totalCells:GRID*GRID,source:LAND_COVER_SOURCE,width,height,sampleSpacingM:Math.max(view.widthMeters/width,view.heightMeters/height),loadedAt:now};
}
export function ignitionBarrier(cover,ignition){
 if(!cover)return 'Land-cover barriers are not ready. Spread is paused.';
 const x=Math.max(0,Math.min(GRID-1,Math.floor(ignition.x*GRID))),y=Math.max(0,Math.min(GRID-1,Math.floor(ignition.y*GRID))),kind=cover.kinds[y*GRID+x];
 return kind===1?'':kind===2?'Ignition is in a mapped water barrier. Choose mapped land.':kind===3?'Ignition is in a mapped ice / snow barrier. Choose mapped land.':kind===4?'Ignition is on bare rock / sand, which cannot burn. Choose vegetated land.':kind===5?'Ignition is on a road, which cannot burn. Choose vegetated land.':'Land cover is unknown at ignition. Choose mapped land.';
}
// Non-fuel surfaces on top of the mapped land cover: bare rock / sand / clay
// (NLCD 31 dominant) and cells that are mostly road pavement cannot burn.
// Partial road cover is kept in `roads` so fuel and spread shrink with it.
export const BARREN_KIND=4,ROAD_KIND=5;
export function applyFuelBreaks(cover,roads=null,breakFraction=.5){
 if(!cover)return null;
 const burnable=cover.burnable.slice(),kinds=cover.kinds.slice(),fractions=roads?.fractions?.length===GRID*GRID?roads.fractions:null;let barrenCells=0,roadCells=0;
 for(let i=0;i<burnable.length;i++){
  if(!burnable[i])continue;
  if(cover.classes[i]===31){burnable[i]=0;kinds[i]=BARREN_KIND;barrenCells++;}
  else if(fractions&&fractions[i]>=breakFraction){burnable[i]=0;kinds[i]=ROAD_KIND;roadCells++;}
 }
 return {...cover,burnable,kinds,roads:fractions,barrenCells,roadCells,roadsMapped:Boolean(fractions)};
}
