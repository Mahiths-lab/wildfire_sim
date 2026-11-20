'use client';
import {memo,useEffect,useMemo,useRef,useState} from 'react';
import {GRID,sampleWeather,windVector} from '../../lib/fire-model.mjs';
import {makeTerrainView,panTerrainCenter,zoomTerrainSpan,MIN_SPAN_KM,MAX_SPAN_KM,locationAt,elevationAt} from '../../lib/terrain-geo.mjs';
import {paintWeatherLayer} from '../../lib/weather-layer.mjs';
import {loadBasemap,loadElevation,paintBasemap,makeHillshade} from '../../lib/terrain-client.mjs';

const wrap=v=>((v%1.18)+1.18)%1.18-.09;
export default memo(function Terrain({arrivals,minute,weather,center,onCenterChange,windVisible,fireVisible,ignition,onIgnite,prediction,spanKm,onSpanChange,onViewChange,onTerrainChange,theme,weatherOverlay=null,selectionLabel='Ignition'}){
 const canvasRef=useRef(null),baseRef=useRef(null),latest=useRef({}),zoomRef=useRef(spanKm),zoomTimer=useRef(null),wheelAt=useRef(0);
 const [size,setSize]=useState({width:0,height:0}),[maps,setMaps]=useState([]),[terrain,setTerrain]=useState(null),[mapError,setMapError]=useState(''),[elevationError,setElevationError]=useState(''),[retry,setRetry]=useState(0),[previewSpan,setPreviewSpan]=useState(spanKm),[zooming,setZooming]=useState(false);
 const dragRef=useRef(null),panEndedAt=useRef(-Infinity);
 const [panning,setPanning]=useState(false);
 const {lat,lon}=center;
 const viewResult=useMemo(()=>{if(!size.width||!size.height)return {};try{return {view:makeTerrainView(lat,lon,spanKm,size.width,size.height)};}catch(error){return {error:error.message};}},[lat,lon,spanKm,size.width,size.height]);
 const view=viewResult.view;
 latest.current={arrivals,minute,weather,windVisible,fireVisible,ignition,prediction,theme,view,onIgnite,onSpanChange,weatherOverlay};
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
  const controller=new AbortController();setMaps([]);setTerrain(null);setMapError('');setElevationError('');onViewChange(view);onTerrainChange(null);
  loadBasemap(view,controller.signal).then(value=>{if(!controller.signal.aborted)setMaps(value);}).catch(error=>{if(!controller.signal.aborted)setMapError(error.message);});
  loadElevation(view,controller.signal).then(value=>{if(!controller.signal.aborted){setTerrain(value);onTerrainChange(value);}}).catch(error=>{if(!controller.signal.aborted)setElevationError(error.message);});
  return()=>controller.abort();
 },[view,viewResult.error,onViewChange,onTerrainChange,retry]);

 useEffect(()=>{
  if(!view)return;const canvas=document.createElement('canvas');canvas.width=size.width;canvas.height=size.height;const ctx=canvas.getContext('2d'),dark=theme==='dark';ctx.fillStyle=dark?'#1d2529':'#eef0e9';ctx.fillRect(0,0,size.width,size.height);
  if(maps.length)paintBasemap(ctx,maps,view,size.width,size.height,dark);
  if(terrain){const hillshade=makeHillshade(terrain,dark);ctx.drawImage(hillshade,0,0,size.width,size.height);}
  baseRef.current=canvas;
 },[view,maps,terrain,theme,size]);

 useEffect(()=>{
  const canvas=canvasRef.current,ctx=canvas.getContext('2d');let frame=0,previous=0,lastArrival=null,lastMinute=-1;
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)').matches,burn=document.createElement('canvas'),resolution=GRID*3;burn.width=resolution;burn.height=resolution;const bc=burn.getContext('2d');
  function draw(timestamp){
   if(timestamp-previous<35){frame=requestAnimationFrame(draw);return;}previous=timestamp;
   const width=canvas.clientWidth,height=canvas.clientHeight;
   const {arrivals,minute,weather,windVisible,fireVisible,ignition,prediction,theme,view,weatherOverlay}=latest.current,dark=theme==='dark';
   if(!width||!height){frame=requestAnimationFrame(draw);return;}
   ctx.clearRect(0,0,width,height);ctx.fillStyle=dark?'#1d2529':'#eef0e9';ctx.fillRect(0,0,width,height);ctx.save();if(dragRef.current)ctx.translate(dragRef.current.dx,dragRef.current.dy);if(baseRef.current)ctx.drawImage(baseRef.current,0,0,width,height);
   if(fireVisible){
    if(lastArrival!==arrivals||lastMinute!==Math.floor(minute*2)){
     const pixels=bc.createImageData(resolution,resolution);
     for(let py=0;py<resolution;py++)for(let px=0;px<resolution;px++){
      const gx=Math.max(0,Math.min(GRID-1,px/(resolution-1)*GRID-.5)),gy=Math.max(0,Math.min(GRID-1,py/(resolution-1)*GRID-.5)),x=Math.min(GRID-2,Math.floor(gx)),y=Math.min(GRID-2,Math.floor(gy)),fx=gx-x,fy=gy-y;
      const a=arrivals[y*GRID+x],b=arrivals[y*GRID+x+1],c=arrivals[(y+1)*GRID+x],d=arrivals[(y+1)*GRID+x+1];if(!Number.isFinite(a+b+c+d))continue;
      const t=a*(1-fx)*(1-fy)+b*fx*(1-fy)+c*(1-fx)*fy+d*fx*fy;if(t>minute)continue;
      const age=minute-t,active=age<18,j=(py*resolution+px)*4;pixels.data[j]=active?255:177;pixels.data[j+1]=active?120+Math.max(0,18-age)*1.4:92;pixels.data[j+2]=active?32:43;pixels.data[j+3]=active?210:140;
     }
     bc.putImageData(pixels,0,0);lastArrival=arrivals;lastMinute=Math.floor(minute*2);
    }
    ctx.drawImage(burn,0,0,width,height);
   }
   paintWeatherLayer(ctx,weatherOverlay,width,height);
   const wind=windVisible?sampleWeather(weather,minute):null,vector=wind?windVector(wind.windDegree):null;
   if(windVisible){const seconds=reduced?0:timestamp/1000,speed=Math.max(.004,wind.windKph*.0008);for(let i=0;i<49;i++){
    const px=wrap((i*.618034)%1+vector.x*seconds*speed)*width,py=wrap((i*.414214)%1+vector.y*seconds*speed)*height,length=22+(i%5)*8;
    ctx.strokeStyle=dark?'rgba(223,237,224,.7)':'rgba(35,57,42,.6)';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(px-vector.x*length,py-vector.y*length);ctx.lineTo(px,py);ctx.stroke();
    ctx.fillStyle=dark?'#d6e7d9':'#314b38';ctx.beginPath();ctx.moveTo(px,py);ctx.lineTo(px-vector.x*5-vector.y*2,py-vector.y*5+vector.x*2);ctx.lineTo(px-vector.x*5+vector.y*2,py-vector.y*5-vector.x*2);ctx.fill();
   }}
   const ix=ignition.x*width,iy=ignition.y*height;
   if(prediction&&view){let x=ix,y=iy;ctx.save();ctx.strokeStyle=dark?'#fff':'#111';ctx.fillStyle=dark?'#fff':'#111';ctx.lineWidth=1.5;ctx.setLineDash([5,5]);ctx.beginPath();ctx.moveTo(x,y);for(const s of prediction.steps){const v=windVector((s.bearingDeg+180)%360);x+=v.x*s.headRate*60/view.widthMeters*width;y+=v.y*s.headRate*60/view.heightMeters*height;ctx.lineTo(x,y);}ctx.stroke();ctx.setLineDash([]);x=ix;y=iy;ctx.font='10px Arial';for(const s of prediction.steps){const v=windVector((s.bearingDeg+180)%360);x+=v.x*s.headRate*60/view.widthMeters*width;y+=v.y*s.headRate*60/view.heightMeters*height;ctx.beginPath();ctx.arc(x,y,3,0,Math.PI*2);ctx.fill();ctx.fillText(`+${s.minute}m`,x+7,y-5);}ctx.restore();}
   ctx.strokeStyle=dark?'#fff':'#111';ctx.lineWidth=1.5;ctx.beginPath();ctx.arc(ix,iy,9,0,Math.PI*2);ctx.stroke();ctx.fillStyle='#ffe464';ctx.beginPath();ctx.arc(ix,iy,4,0,Math.PI*2);ctx.fill();ctx.restore();frame=requestAnimationFrame(draw);
  }
  frame=requestAnimationFrame(draw);return()=>cancelAnimationFrame(frame);
 },[]);

 function startPan(event){
  if(event.button!==2||!view)return;
  event.preventDefault();clearTimeout(zoomTimer.current);zoomRef.current=spanKm;setPreviewSpan(spanKm);setZooming(false);
  const rect=event.currentTarget.getBoundingClientRect();
  dragRef.current={pointerId:event.pointerId,startX:event.clientX,startY:event.clientY,dx:0,dy:0,view,width:rect.width,height:rect.height};
  event.currentTarget.setPointerCapture(event.pointerId);setPanning(true);
 }
 function movePan(event){const drag=dragRef.current;if(!drag||drag.pointerId!==event.pointerId)return;drag.dx=event.clientX-drag.startX;drag.dy=event.clientY-drag.startY;}
 function finishPan(event,cancel=false){
  const drag=dragRef.current;if(!drag||drag.pointerId!==event.pointerId)return;
  if(!cancel){drag.dx=event.clientX-drag.startX;drag.dy=event.clientY-drag.startY;}
  dragRef.current=null;setPanning(false);panEndedAt.current=performance.now();
  if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);
  if(!cancel&&Math.hypot(drag.dx,drag.dy)>2&&latest.current.view?.id===drag.view.id)onCenterChange(panTerrainCenter(drag.view,drag.dx,drag.dy,drag.width,drag.height));
 }
 function chooseIgnition(event){if(event.button!==0||dragRef.current||performance.now()-panEndedAt.current<400||performance.now()-wheelAt.current<400)return;const rect=event.currentTarget.getBoundingClientRect();onIgnite({x:Math.max(.02,Math.min(.98,(event.clientX-rect.left)/rect.width)),y:Math.max(.02,Math.min(.98,(event.clientY-rect.top)/rect.height))});}
 function zoom(next){clearTimeout(zoomTimer.current);next=Math.min(MAX_SPAN_KM,Math.max(MIN_SPAN_KM,next));zoomRef.current=next;setPreviewSpan(next);onSpanChange(Number(next.toFixed(3)));setZooming(false);}
 const point=view?locationAt(view,ignition.x,ignition.y):null,height=elevationAt(terrain,ignition.x,ignition.y),scaleKm=spanKm>=50?10:spanKm>=10?2:spanKm>=5?1:.5;
 return <div className="terrain-widget"><div className="terrain-shell"><canvas ref={canvasRef} className={`terrain-canvas${panning?' is-panning':''}`} tabIndex={0} aria-label={`Geographic terrain map. Hold the right mouse button and drag to pan. Pinch or scroll to zoom. Left-click to move ${selectionLabel.toLowerCase()}. Arrow keys pan; plus and minus keys zoom.`} onClick={chooseIgnition} onContextMenu={event=>event.preventDefault()} onPointerDown={startPan} onPointerMove={movePan} onPointerUp={event=>finishPan(event)} onPointerCancel={event=>finishPan(event,true)} onLostPointerCapture={event=>finishPan(event,true)} onKeyDown={event=>{if(view&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)){event.preventDefault();const dx=event.key==='ArrowLeft'?size.width/4:event.key==='ArrowRight'?-size.width/4:0,dy=event.key==='ArrowUp'?size.height/4:event.key==='ArrowDown'?-size.height/4:0;onCenterChange(panTerrainCenter(view,dx,dy,size.width,size.height));return;}if(['+','=','-','Home'].includes(event.key)){event.preventDefault();zoom(event.key==='-'?spanKm*1.4:event.key==='Home'?10:spanKm/1.4);}}}/><div className="terrain-label">{terrain?'REAL TERRAIN':elevationError?'ELEVATION UNAVAILABLE':'LOADING ELEVATION'} <span>·</span> <output aria-label="Terrain width">{previewSpan.toFixed(1)}</output> × {view?(view.heightMeters/1000).toFixed(1):'…'} KM</div><div className="north-mark">N<svg width="18" height="24" viewBox="0 0 18 24"><path fill="currentColor" d="m9 1 8 22-8-6-8 6Z"/></svg></div><div className="terrain-zoom"><button type="button" aria-label="Zoom in terrain" disabled={spanKm<=MIN_SPAN_KM} onClick={()=>zoom(spanKm/1.4)}>+</button><button type="button" aria-label="Zoom out terrain" disabled={spanKm>=MAX_SPAN_KM} onClick={()=>zoom(spanKm*1.4)}>−</button></div>{zooming&&<div className="terrain-loading">Resize to {previewSpan.toFixed(1)} km…</div>}<div className="map-legend"><span><i className="ignition-dot"/>{selectionLabel}</span>{fireVisible&&<><span><i className="fire-dot"/>Active fire</span><span><i className="burn-dot"/>Burned</span></>}</div><div className="map-scale" style={{width:`${scaleKm/spanKm*100}%`}}><span/>{scaleKm} km</div></div><div className="terrain-information"><span>{terrain?`Elevation ${terrain.minElevation.toFixed(0)}–${terrain.maxElevation.toFixed(0)} m · ignition ${height?.toFixed(0)} m`:elevationError||viewResult.error||'Loading real elevation…'}{(elevationError||viewResult.error)&&' · flat-ground model until data is available'}</span>{(elevationError||mapError)&&<button className="text-button" onClick={()=>setRetry(n=>n+1)}>Retry terrain</button>}<span aria-label={`${selectionLabel} coordinates`}>{point?`${point.lat.toFixed(4)}, ${point.lon.toFixed(4)}`:''}</span></div>{mapError&&<p className="terrain-warning">{mapError} Elevation data can still be used independently.</p>}<div className="terrain-attribution"><span>Right-drag / arrow keys to pan · Pinch / scroll to zoom · moving the map resets playback</span><span><a href="https://www.usgs.gov/programs/national-geospatial-program/national-map" target="_blank" rel="noreferrer">USGS The National Map</a> · <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noreferrer">Elevation: Mapzen / USGS & other sources</a></span></div></div>;
});
