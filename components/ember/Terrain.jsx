'use client';
import {memo,useEffect,useMemo,useRef,useState} from 'react';
import {GRID,sampleWeather,windVector} from '../../lib/fire-model.mjs';
import {makeTerrainView,paddedView,panTerrainCenter,zoomTerrainSpan,MIN_SPAN_KM,MAX_SPAN_KM,locationAt,elevationAt} from '../../lib/terrain-geo.mjs';
import {viewRectangle,pointInView} from '../../lib/simulation-camera.mjs';
import {paintWeatherLayer} from '../../lib/weather-layer.mjs';
import {loadBasemap,preloadBasemap,MAP_PRELOAD_PAD,loadElevation,paintBasemap,makeHillshade} from '../../lib/terrain-client.mjs';

const wrap=v=>((v%1.18)+1.18)%1.18-.09;
export default memo(function Terrain({arrivals,minute,weather,center,onCenterChange,windVisible,fireVisible,ignition,onIgnite,prediction,spanKm,onSpanChange,onViewChange,onTerrainChange,theme,weatherOverlay=null,selectionLabel='Ignition',fireView=null,cellState=null,cellLayer='fire',buildingData=null,roadData=null}){
 const canvasRef=useRef(null),baseRef=useRef(null),latest=useRef({}),zoomRef=useRef(spanKm),zoomTimer=useRef(null),wheelAt=useRef(0);
 const [size,setSize]=useState({width:0,height:0}),[maps,setMaps]=useState([]),[terrain,setTerrain]=useState(null),[mapError,setMapError]=useState(''),[elevationError,setElevationError]=useState(''),[retry,setRetry]=useState(0),[previewSpan,setPreviewSpan]=useState(spanKm),[zooming,setZooming]=useState(false);
 const dragRef=useRef(null),panEndedAt=useRef(-Infinity),mapStyleLoaded=useRef(null);
 const [panning,setPanning]=useState(false),[draggingIgnition,setDraggingIgnition]=useState(false),[mapStyle,setMapStyle]=useState('satellite');const buildingCanvas=useRef(null),roadCanvas=useRef(null);
 const {lat,lon}=center;
 const viewResult=useMemo(()=>{if(!size.width||!size.height)return {};try{return {view:makeTerrainView(lat,lon,spanKm,size.width,size.height)};}catch(error){return {error:error.message};}},[lat,lon,spanKm,size.width,size.height]);
 const view=viewResult.view;
 latest.current={arrivals,minute,weather,windVisible,fireVisible,ignition,prediction,theme,view,onIgnite,onSpanChange,weatherOverlay,fireView,cellState,cellLayer,buildingData};
 useEffect(()=>{zoomRef.current=spanKm;setPreviewSpan(spanKm);setZooming(false);},[spanKm]);

 useEffect(()=>{
  const canvas=canvasRef.current;
  const resize=()=>{const rect=canvas.getBoundingClientRect(),width=Math.round(rect.width),height=Math.round(rect.height),ratio=Math.min(window.devicePixelRatio||1,2);canvas.width=width*ratio;canvas.height=height*ratio;canvas.getContext('2d').setTransform(ratio,0,0,ratio,0,0);setSize(old=>old.width===width&&old.height===height?old:{width,height});};
  const observer=new ResizeObserver(resize);observer.observe(canvas);resize();
  const wheel=event=>{if(event.shiftKey)return;event.preventDefault();if(dragRef.current)return;const delta=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?canvas.clientHeight:1);if(!Number.isFinite(delta))return;wheelAt.current=performance.now();zoomRef.current=zoomTerrainSpan(zoomRef.current,delta,event.ctrlKey);setPreviewSpan(zoomRef.current);setZooming(true);clearTimeout(zoomTimer.current);zoomTimer.current=setTimeout(()=>{latest.current.onSpanChange(Number(zoomRef.current.toFixed(3)));setZooming(false);},350);};
  canvas.addEventListener('wheel',wheel,{passive:false});
  return()=>{observer.disconnect();canvas.removeEventListener('wheel',wheel);clearTimeout(zoomTimer.current);};
 },[]);

 useEffect(()=>{
  if(!view){if(viewResult.error){setMaps([]);setTerrain(null);baseRef.current=null;onViewChange(null);onTerrainChange(null);}return;}
  // Keep the previous tiles on screen while the new view loads: tiles are placed by
  // world coordinates, so they stay correctly positioned after a pan. Clear only on style change.
  const controller=new AbortController();if(mapStyleLoaded.current!==mapStyle){setMaps([]);mapStyleLoaded.current=mapStyle;}setTerrain(null);setMapError('');setElevationError('');onViewChange(view);onTerrainChange(null);
  loadBasemap(view,controller.signal,mapStyle).then(value=>{if(controller.signal.aborted)return;setMaps(value);return preloadBasemap(view,controller.signal,mapStyle).then(ring=>{if(!controller.signal.aborted&&ring.length)setMaps(ring);});}).catch(error=>{if(!controller.signal.aborted&&error.name!=='AbortError')setMapError(error.message);});
  loadElevation(view,controller.signal).then(value=>{if(!controller.signal.aborted){setTerrain(value);onTerrainChange(value);}}).catch(error=>{if(!controller.signal.aborted)setElevationError(error.message);});
  return()=>controller.abort();
 },[view,viewResult.error,onViewChange,onTerrainChange,retry,mapStyle]);

 useEffect(()=>{
  // The base layer extends past the viewport by the preload ring so a pan drag shows imagery.
  if(!view)return;const pad=MAP_PRELOAD_PAD,ox=Math.round(size.width*pad),oy=Math.round(size.height*pad),canvas=document.createElement('canvas');canvas.width=size.width+2*ox;canvas.height=size.height+2*oy;const ctx=canvas.getContext('2d'),dark=theme==='dark';ctx.fillStyle=dark?'#1d2529':'#eef0e9';ctx.fillRect(0,0,canvas.width,canvas.height);
  if(maps.length)paintBasemap(ctx,maps,paddedView(view,pad),canvas.width,canvas.height,dark);
  if(terrain){const hillshade=makeHillshade(terrain,dark);ctx.drawImage(hillshade,ox,oy,size.width,size.height);}
  canvas.offsetX=ox;canvas.offsetY=oy;
  baseRef.current=canvas;
 },[view,maps,terrain,theme,size]);

 useEffect(()=>{
  buildingCanvas.current=null;if(!view||!buildingData?.bundle)return;
  const layer=document.createElement('canvas');layer.width=size.width;layer.height=size.height;const ctx=layer.getContext('2d');
  ctx.strokeStyle=theme==='dark'?'#a4a7b5':'#5b5e66';ctx.fillStyle=theme==='dark'?'#63697966':'#7b7f8a44';ctx.lineWidth=.7;
  for(const feature of buildingData.bundle.features){ctx.beginPath();feature.coordinates.forEach(([lon,lat],i)=>{const p=pointInView(view,{lat,lon});if(i===0)ctx.moveTo(p.x*size.width,p.y*size.height);else ctx.lineTo(p.x*size.width,p.y*size.height);});ctx.closePath();ctx.fill();ctx.stroke();}
  buildingCanvas.current=layer;
 },[view,buildingData,size,theme]);
 // Road pavement mask in camera coordinates: fire is erased where roads run,
 // because pavement does not burn even when its simulation cell does.
 useEffect(()=>{
  roadCanvas.current=null;if(!view||!roadData?.bundle)return;
  const layer=document.createElement('canvas');layer.width=size.width;layer.height=size.height;const ctx=layer.getContext('2d'),mpp=view.widthMeters/size.width;
  ctx.strokeStyle='#000';ctx.lineCap='round';ctx.lineJoin='round';
  for(const feature of roadData.bundle.features){ctx.lineWidth=Math.max(1,feature.widthM/mpp);ctx.beginPath();feature.coordinates.forEach(([lon,lat],i)=>{const p=pointInView(view,{lat,lon});if(i===0)ctx.moveTo(p.x*size.width,p.y*size.height);else ctx.lineTo(p.x*size.width,p.y*size.height);});ctx.stroke();}
  roadCanvas.current=layer;
 },[view,roadData,size]);
 useEffect(()=>{
  const canvas=canvasRef.current,ctx=canvas.getContext('2d');let frame=0,previous=0,lastArrival=null,lastMinute=-1,lastCellState=null,lastLayer=null;
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)').matches,burn=document.createElement('canvas'),fireLayer=document.createElement('canvas'),resolution=GRID*3;burn.width=resolution;burn.height=resolution;const bc=burn.getContext('2d');
  function draw(timestamp){
   if(timestamp-previous<35){frame=requestAnimationFrame(draw);return;}previous=timestamp;
   const width=canvas.clientWidth,height=canvas.clientHeight;
   const {arrivals,minute,weather,windVisible,fireVisible,ignition,prediction,theme,view,weatherOverlay,fireView,cellState,cellLayer}=latest.current,dark=theme==='dark';
   if(!width||!height){frame=requestAnimationFrame(draw);return;}
   ctx.clearRect(0,0,width,height);ctx.fillStyle=dark?'#1d2529':'#eef0e9';ctx.fillRect(0,0,width,height);ctx.save();if(dragRef.current?.mode==='pan')ctx.translate(dragRef.current.dx,dragRef.current.dy);if(baseRef.current){const base=baseRef.current;ctx.drawImage(base,-base.offsetX,-base.offsetY,base.width,base.height);}
   if(buildingCanvas.current)ctx.drawImage(buildingCanvas.current,0,0,width,height);
   const rect=fireView&&view?viewRectangle(fireView,view,width,height):{x:0,y:0,width,height};
   if(fireVisible&&arrivals){
    if(lastArrival!==arrivals||lastMinute!==Math.floor(minute*2)||lastCellState!==cellState||lastLayer!==cellLayer){
     const pixels=bc.createImageData(resolution,resolution);
     for(let py=0;py<resolution;py++)for(let px=0;px<resolution;px++){
      const gx=Math.min(GRID-1,Math.floor(px/resolution*GRID)),gy=Math.min(GRID-1,Math.floor(py/resolution*GRID)),i=gy*GRID+gx,j=(py*resolution+px)*4;
      if(cellState&&cellLayer!=='fire'){
       if(!cellState.burnable[i])continue;
       const v=Math.max(0,Math.min(1,cellLayer==='fuel'?cellState.remaining[i]/100:cellState.moisture[i]/50));
       pixels.data[j]=Math.round(220*(1-v)+35*v);pixels.data[j+1]=Math.round(130*(1-v)+(cellLayer==='fuel'?145:110)*v);pixels.data[j+2]=Math.round(50*(1-v)+(cellLayer==='fuel'?65:235)*v);pixels.data[j+3]=110;continue;
      }
      // Arrival time between cell centres is interpolated bilinearly, so the drawn
      // perimeter is the smooth "arrived by now" contour rather than square cells.
      // Cells that never burn (barriers, past the run) stay unburned at cell level.
      if(!Number.isFinite(arrivals[i]))continue;
      const u=Math.max(0,Math.min(GRID-1,(px+.5)/resolution*GRID-.5)),v=Math.max(0,Math.min(GRID-1,(py+.5)/resolution*GRID-.5));
      const x0=Math.floor(u),y0=Math.floor(v),x1=Math.min(GRID-1,x0+1),y1=Math.min(GRID-1,y0+1),fx=u-x0,fy=v-y0;
      const at=k=>{const value=arrivals[k];return Number.isFinite(value)?value:minute+30;};
      const t=(at(y0*GRID+x0)*(1-fx)+at(y0*GRID+x1)*fx)*(1-fy)+(at(y1*GRID+x0)*(1-fx)+at(y1*GRID+x1)*fx)*fy;
      if(t>minute)continue;
      const age=minute-t,residence=cellState?cellState.residence[i]:6,active=age<(cellState?residence*3:18);
      pixels.data[j]=active?255:125;pixels.data[j+1]=active?Math.round(100+50*Math.exp(-age/residence)):72;pixels.data[j+2]=active?32:43;pixels.data[j+3]=active?210:145;
     }
     bc.putImageData(pixels,0,0);lastArrival=arrivals;lastMinute=Math.floor(minute*2);lastCellState=cellState;lastLayer=cellLayer;
    }
    if(roadCanvas.current&&cellLayer==='fire'){
     if(fireLayer.width!==width||fireLayer.height!==height){fireLayer.width=width;fireLayer.height=height;}
     const fc=fireLayer.getContext('2d');fc.globalCompositeOperation='source-over';fc.clearRect(0,0,width,height);fc.drawImage(burn,rect.x,rect.y,rect.width,rect.height);
     fc.globalCompositeOperation='destination-out';fc.drawImage(roadCanvas.current,0,0,width,height);fc.globalCompositeOperation='source-over';ctx.drawImage(fireLayer,0,0,width,height);
    }else ctx.drawImage(burn,rect.x,rect.y,rect.width,rect.height);
   }
   if(fireView){ctx.save();ctx.strokeStyle=dark?'#d6d9e0':'#343943';ctx.lineWidth=1;ctx.setLineDash([6,4]);ctx.strokeRect(rect.x,rect.y,rect.width,rect.height);ctx.restore();}
   paintWeatherLayer(ctx,weatherOverlay,width,height);
   const wind=windVisible?sampleWeather(weather,minute):null,vector=wind?windVector(wind.windDegree):null;
   if(windVisible){const seconds=reduced?0:timestamp/1000,speed=Math.max(.004,wind.windKph*.0008);for(let i=0;i<49;i++){
    const px=wrap((i*.618034)%1+vector.x*seconds*speed)*width,py=wrap((i*.414214)%1+vector.y*seconds*speed)*height,length=22+(i%5)*8;
    ctx.strokeStyle='rgba(255,255,255,.9)';ctx.lineWidth=1.2;ctx.shadowColor='rgba(0,0,0,.45)';ctx.shadowBlur=2;ctx.beginPath();ctx.moveTo(px-vector.x*length,py-vector.y*length);ctx.lineTo(px,py);ctx.stroke();
    ctx.fillStyle='#fff';ctx.beginPath();ctx.moveTo(px,py);ctx.lineTo(px-vector.x*5-vector.y*2,py-vector.y*5+vector.x*2);ctx.lineTo(px-vector.x*5+vector.y*2,py-vector.y*5-vector.x*2);ctx.fill();
   }ctx.shadowColor='transparent';ctx.shadowBlur=0;}
   const marker=dragRef.current?.mode==='ignition'?dragRef.current.preview:ignition;const ix=marker.x*width,iy=marker.y*height;
   if(prediction&&view){let x=ix,y=iy;ctx.save();ctx.strokeStyle=dark?'#fff':'#111';ctx.fillStyle=dark?'#fff':'#111';ctx.lineWidth=1.5;ctx.setLineDash([5,5]);ctx.beginPath();ctx.moveTo(x,y);for(const s of prediction.steps){const v=windVector((s.bearingDeg+180)%360);x+=v.x*s.headRate*60/(fireView||view).widthMeters*rect.width;y+=v.y*s.headRate*60/(fireView||view).heightMeters*rect.height;ctx.lineTo(x,y);}ctx.stroke();ctx.setLineDash([]);x=ix;y=iy;ctx.font='10px Arial';for(const s of prediction.steps){const v=windVector((s.bearingDeg+180)%360);x+=v.x*s.headRate*60/(fireView||view).widthMeters*rect.width;y+=v.y*s.headRate*60/(fireView||view).heightMeters*rect.height;ctx.beginPath();ctx.arc(x,y,3,0,Math.PI*2);ctx.fill();ctx.fillText(`+${s.minute}m`,x+7,y-5);}ctx.restore();}
   ctx.strokeStyle=dark?'#fff':'#111';ctx.lineWidth=1.5;ctx.beginPath();ctx.arc(ix,iy,9,0,Math.PI*2);ctx.stroke();ctx.fillStyle='#ffe464';ctx.beginPath();ctx.arc(ix,iy,4,0,Math.PI*2);ctx.fill();ctx.restore();frame=requestAnimationFrame(draw);
  }
  frame=requestAnimationFrame(draw);return()=>cancelAnimationFrame(frame);
 },[]);

 function startPan(event){
  if(!view||![0,2].includes(event.button))return;
  const rect=event.currentTarget.getBoundingClientRect(),x=(event.clientX-rect.left)/rect.width,y=(event.clientY-rect.top)/rect.height;
  const mode=event.button===2?'pan':Math.hypot((x-ignition.x)*rect.width,(y-ignition.y)*rect.height)<=20?'ignition':null;
  if(!mode)return;event.preventDefault();clearTimeout(zoomTimer.current);zoomRef.current=spanKm;setPreviewSpan(spanKm);setZooming(false);
  dragRef.current={mode,pointerId:event.pointerId,startX:event.clientX,startY:event.clientY,dx:0,dy:0,view,width:rect.width,height:rect.height,rect,preview:{x,y}};
  event.currentTarget.setPointerCapture(event.pointerId);setPanning(mode==='pan');setDraggingIgnition(mode==='ignition');
 }
 function movePan(event){const drag=dragRef.current;if(!drag||drag.pointerId!==event.pointerId)return;drag.dx=event.clientX-drag.startX;drag.dy=event.clientY-drag.startY;drag.preview={x:Math.max(0,Math.min(.999,(event.clientX-drag.rect.left)/drag.width)),y:Math.max(0,Math.min(.999,(event.clientY-drag.rect.top)/drag.height))};}
 function finishPan(event,cancel=false){
  const drag=dragRef.current;if(!drag||drag.pointerId!==event.pointerId)return;if(!cancel)movePan(event);
  dragRef.current=null;setPanning(false);setDraggingIgnition(false);panEndedAt.current=performance.now();
  if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);
  if(cancel||latest.current.view?.id!==drag.view.id)return;
  if(drag.mode==='ignition')latest.current.onIgnite(drag.preview);
  else if(Math.hypot(drag.dx,drag.dy)>2)onCenterChange(panTerrainCenter(drag.view,drag.dx,drag.dy,drag.width,drag.height));
 }
 function chooseIgnition(event){if(event.button!==0||dragRef.current||performance.now()-panEndedAt.current<400||performance.now()-wheelAt.current<400)return;const rect=event.currentTarget.getBoundingClientRect();onIgnite({x:Math.max(.02,Math.min(.98,(event.clientX-rect.left)/rect.width)),y:Math.max(.02,Math.min(.98,(event.clientY-rect.top)/rect.height))});}
 function zoom(next){clearTimeout(zoomTimer.current);next=Math.min(MAX_SPAN_KM,Math.max(MIN_SPAN_KM,next));zoomRef.current=next;setPreviewSpan(next);onSpanChange(Number(next.toFixed(3)));setZooming(false);}
 const point=view?locationAt(view,ignition.x,ignition.y):null,height=elevationAt(terrain,ignition.x,ignition.y),scaleKm=spanKm>=50?10:spanKm>=10?2:spanKm>=5?1:.5;
 return <div className="terrain-widget"><div className="terrain-shell"><canvas ref={canvasRef} className={`terrain-canvas${panning||draggingIgnition?' is-panning':''}`} data-simulation-view={fireView?.id} data-camera-view={view?.id} data-ignition-x={ignition.x} data-ignition-y={ignition.y} tabIndex={0} aria-label={`Geographic terrain map. Hold the right mouse button and drag to pan. Pinch or scroll to zoom. Drag the yellow marker or left-click to move ${selectionLabel.toLowerCase()}. Arrow keys pan; plus and minus keys zoom.`} onClick={chooseIgnition} onContextMenu={event=>event.preventDefault()} onPointerDown={startPan} onPointerMove={movePan} onPointerUp={event=>finishPan(event)} onPointerCancel={event=>finishPan(event,true)} onLostPointerCapture={event=>finishPan(event,true)} onKeyDown={event=>{if(view&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)){event.preventDefault();const dx=event.key==='ArrowLeft'?size.width/4:event.key==='ArrowRight'?-size.width/4:0,dy=event.key==='ArrowUp'?size.height/4:event.key==='ArrowDown'?-size.height/4:0;onCenterChange(panTerrainCenter(view,dx,dy,size.width,size.height));return;}if(['+','=','-','Home'].includes(event.key)){event.preventDefault();zoom(event.key==='-'?spanKm*1.4:event.key==='Home'?10:spanKm/1.4);}}}/><div className="terrain-label">{terrain?'REAL TERRAIN':elevationError?'ELEVATION UNAVAILABLE':'LOADING ELEVATION'} <span>·</span> <output aria-label="Terrain width">{previewSpan.toFixed(1)}</output> × {view?(view.heightMeters/1000).toFixed(1):'…'} KM</div><div className="north-mark">N<svg width="18" height="24" viewBox="0 0 18 24"><path fill="currentColor" d="m9 1 8 22-8-6-8 6Z"/></svg></div><select className="basemap-choice" aria-label="Basemap style" value={mapStyle} onChange={e=>setMapStyle(e.target.value)}><option value="satellite">Satellite / aerial</option><option value="map">Topographic</option></select><div className="terrain-zoom"><button type="button" aria-label="Zoom in terrain" disabled={spanKm<=MIN_SPAN_KM} onClick={()=>zoom(spanKm/1.4)}>+</button><button type="button" aria-label="Zoom out terrain" disabled={spanKm>=MAX_SPAN_KM} onClick={()=>zoom(spanKm*1.4)}>−</button></div>{zooming&&<div className="terrain-loading">Resize to {previewSpan.toFixed(1)} km…</div>}<div className="map-legend"><span><i className="ignition-dot"/>{selectionLabel}</span>{fireVisible&&<><span><i className="fire-dot"/>Active fire</span><span><i className="burn-dot"/>Burned</span></>}</div><div className="map-scale" style={{width:`${scaleKm/spanKm*100}%`}}><span/>{scaleKm} km</div></div>{buildingData?.bundle&&<div className="building-attribution"><a href={buildingData.bundle.source.url} target="_blank" rel="noreferrer">Buildings: {buildingData.bundle.source.name} · ODbL</a></div>}<div className="terrain-information"><span>{terrain?`Elevation ${terrain.minElevation.toFixed(0)}–${terrain.maxElevation.toFixed(0)} m · ignition ${height?.toFixed(0)} m`:elevationError||viewResult.error||'Loading real elevation…'}{(elevationError||viewResult.error)&&' · flat-ground model until data is available'}</span>{(elevationError||mapError)&&<button className="text-button" onClick={()=>setRetry(n=>n+1)}>Retry terrain</button>}<span aria-label={`${selectionLabel} coordinates`}>{point?`${point.lat.toFixed(4)}, ${point.lon.toFixed(4)}`:''}</span></div>{mapError&&<p className="terrain-warning">{mapError} Elevation data can still be used independently.</p>}<div className="terrain-attribution"><span>Right-drag / arrow keys to pan · Pinch / scroll to zoom · map movement preserves playback; drag the yellow marker to move ignition</span><span><a href="https://www.usgs.gov/programs/national-geospatial-program/national-map" target="_blank" rel="noreferrer">USGS The National Map</a> · <a href="https://goto.arcgisonline.com/maps/World_Imagery" target="_blank" rel="noreferrer">Imagery © Esri, Vantor, Earthstar Geographics, GIS User Community</a> · <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noreferrer">Elevation: Mapzen / USGS & other sources</a></span></div></div>;
});
