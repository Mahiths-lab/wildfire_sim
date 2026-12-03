import {windVector} from './fire-model.mjs';
import {kphToMph} from './units.mjs';
import {weatherRecordAt} from './open-meteo-data.mjs';

export const WEATHER_LAYERS={
 wind:{label:'Wind speed + direction',variable:'wind_speed_10m',unit:'km/h',displayUnit:'mph',max:80,colors:['#2867bc','#34b6b2','#e7c74a','#cf3e42']},
 gust:{label:'Wind gust intensity',variable:'wind_gusts_10m',unit:'km/h',displayUnit:'mph',max:120,colors:['#3468b6','#6f8fd2','#d78a41','#a62947']},
 humidity:{label:'Relative humidity (2 m)',variable:'relative_humidity_2m',unit:'%',max:100,colors:['#bb713c','#e1c77e','#6dbba8','#246a9e']},
 soilSurface:{label:'Surface soil moisture (0–1 cm)',variable:'soil_moisture_0_to_1cm',unit:'m³/m³',max:.6,colors:['#b87c4f','#dfc79d','#6caeb8','#315ba0']},
 soil1:{label:'Soil moisture (1–3 cm)',variable:'soil_moisture_1_to_3cm',unit:'m³/m³',max:.6,colors:['#b87c4f','#dfc79d','#6caeb8','#315ba0']},
 soil3:{label:'Soil moisture (3–9 cm)',variable:'soil_moisture_3_to_9cm',unit:'m³/m³',max:.6,colors:['#b87c4f','#dfc79d','#6caeb8','#315ba0']},
 soil9:{label:'Deeper soil moisture (9–27 cm)',variable:'soil_moisture_9_to_27cm',unit:'m³/m³',max:.6,colors:['#b87c4f','#dfc79d','#6caeb8','#315ba0']},
 soil27:{label:'Deep soil moisture (27–81 cm)',variable:'soil_moisture_27_to_81cm',unit:'m³/m³',max:.6,colors:['#b87c4f','#dfc79d','#6caeb8','#315ba0']},
};
export function weatherColor(value,layer){
 if(!Number.isFinite(value))return '#8d949a';
 const t=Math.max(0,Math.min(.999999,value/layer.max))*(layer.colors.length-1),i=Math.floor(t),f=t-i;
 const a=layer.colors[i].match(/\w\w/g).map(v=>parseInt(v,16)),b=layer.colors[i+1].match(/\w\w/g).map(v=>parseInt(v,16));
 return `rgb(${a.map((v,j)=>Math.round(v+(b[j]-v)*f)).join(',')})`;
}
export function paintWeatherLayer(ctx,overlay,width,height){
 if(!overlay)return;const layer=WEATHER_LAYERS[overlay.layer];if(!layer)return;
 ctx.save();
 for(const cell of overlay.cells){
  const location=overlay.bundle.locations[cell.index],record=weatherRecordAt(location,overlay.timestamp),value=record?.values[layer.variable];
  const x=cell.x0*width,y=cell.y0*height,w=(cell.x1-cell.x0)*width,h=(cell.y1-cell.y0)*height,color=weatherColor(value,layer);
  ctx.globalAlpha=.36;ctx.fillStyle=color;ctx.fillRect(x,y,w,h);ctx.globalAlpha=1;ctx.strokeStyle='#fff9';ctx.lineWidth=1;ctx.strokeRect(x,y,w,h);
  const cx=x+w/2,cy=y+h/2;
  if(overlay.layer==='wind'||overlay.layer==='gust'){
   const v=record?.values,vector=v?.wind_direction_10m!=null?windVector(v.wind_direction_10m):null;
   if(vector&&v.wind_speed_10m!=null){
    const length=Math.min(w*.5,h*.5,25+v.wind_speed_10m*.4),radius=Math.min(30,6+(v.wind_gusts_10m||0)/5);
    if(v.wind_gusts_10m!=null){ctx.strokeStyle='#fff';ctx.setLineDash([3,3]);ctx.beginPath();ctx.arc(cx,cy,radius,0,Math.PI*2);ctx.stroke();ctx.setLineDash([]);}
    ctx.strokeStyle='#17232b';ctx.lineWidth=6;ctx.beginPath();ctx.moveTo(cx-vector.x*length/2,cy-vector.y*length/2);ctx.lineTo(cx+vector.x*length/2,cy+vector.y*length/2);ctx.stroke();
    ctx.strokeStyle='#fff';ctx.lineWidth=3;ctx.stroke();
    const ex=cx+vector.x*length/2,ey=cy+vector.y*length/2;ctx.fillStyle='#fff';ctx.beginPath();ctx.moveTo(ex,ey);ctx.lineTo(ex-vector.x*10-vector.y*5,ey-vector.y*10+vector.x*5);ctx.lineTo(ex-vector.x*10+vector.y*5,ey-vector.y*10-vector.x*5);ctx.fill();
   }
  }
  const label=value==null?'No data':layer.displayUnit==='mph'?`${kphToMph(value).toFixed(0)} mph`:`${value.toFixed(layer.max<1?3:0)} ${layer.unit}`;
  ctx.font='bold 11px Arial';ctx.textAlign='center';ctx.lineWidth=4;ctx.strokeStyle='#fff';ctx.strokeText(label,cx,cy+Math.min(45,h*.35));ctx.fillStyle='#15212c';ctx.fillText(label,cx,cy+Math.min(45,h*.35));
 }
 ctx.restore();
}
