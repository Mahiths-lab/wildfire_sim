'use client';
import {compass} from '../../lib/fire-model.mjs';
import {kphToMph} from '../../lib/units.mjs';
export const number=(value)=>Number.isFinite(value)?new Intl.NumberFormat('en-US',{maximumFractionDigits:1,notation:Math.abs(value)>=1000000?'compact':'standard'}).format(value):'—';
export function WindCompass({degree}){
 return <svg className="wind-compass" viewBox="0 0 150 150" role="img" aria-label={`Wind from ${compass(degree)} toward ${compass(degree+180)}`}><circle cx="75" cy="75" r="47" fill="none" stroke="#98a59e" strokeWidth=".8"/><path d="M28 75h94M75 28v94" stroke="#c2cbc5" strokeWidth=".7"/><g fill="#365448" fontSize="11" textAnchor="middle"><text x="75" y="17">N</text><text x="75" y="142">S</text><text x="12" y="79">W</text><text x="137" y="79">E</text></g><g transform={`rotate(${degree} 75 75)`}><path d="M75 35v79" stroke="#174934" strokeWidth="2.4"/><path d="m69 103 6 13 6-13" fill="#174934"/><circle cx="75" cy="36" r="5" fill="#c4e18d"/><circle cx="75" cy="114" r="4" fill="#f28a43"/></g></svg>;
}
export function ForecastChart({weather}){
 const points=[{...weather.current,label:'Now'},...weather.hours];
 const max=Math.max(12,...points.map(p=>kphToMph(p.gustKph)))*1.2,W=620,H=138,left=34,right=14,top=12,bottom=29;
 const x=i=>left+i*(W-left-right)/Math.max(1,points.length-1),y=v=>top+(1-v/max)*(H-top-bottom);
 const path=points.map((p,i)=>`${i?'L':'M'}${x(i)},${y(kphToMph(p.windKph))}`).join(' '),gust=points.map((p,i)=>`${i?'L':'M'}${x(i)},${y(kphToMph(p.gustKph))}`).join(' ');
 return <><svg className="forecast-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${weather.mode==='demo'?'Illustrative':weather.source||'WeatherAPI'} hourly wind speed and gust forecast in miles per hour`}>
  {[0,1,2,3].map(i=><g key={i}><line x1={left} y1={y(max*i/3)} x2={W-right} y2={y(max*i/3)} stroke="#e3e8e1"/><text x={left-8} y={y(max*i/3)+4} textAnchor="end" fill="#768277" fontSize="10">{Math.round(max*i/3)}</text></g>)}
  <path d={`${path} L${x(points.length-1)},${y(0)} L${left},${y(0)} Z`} fill="#e1edcf" opacity=".65"/><path d={gust} fill="none" stroke="#a9b79b" strokeWidth="1.3" strokeDasharray="4 4"/><path d={path} fill="none" stroke="#4f7f39" strokeWidth="2.2"/>
  {points.map((p,i)=><g key={i}><circle cx={x(i)} cy={y(kphToMph(p.windKph))} r="2.8" fill="#4f7f39"><title>{`${p.label}: ${Math.round(kphToMph(p.windKph))} mph, gust ${Math.round(kphToMph(p.gustKph))}, from ${compass(p.windDegree)}`}</title></circle>{(i%2===0||i===points.length-1)&&<text x={x(i)} y={H-7} textAnchor="middle" fill="#677568" fontSize="10">{p.label}</text>}</g>)}
 </svg><div className="direction-row"><span>Wind toward</span>{points.filter((_,i)=>i%2===0).map((p,i)=><span key={i} title={`From ${compass(p.windDegree)} toward ${compass(p.windDegree+180)}`} style={{transform:`rotate(${p.windDegree+180}deg)`}}>↑</span>)}</div><div className="chart-key"><span><i/>Wind speed</span><span><i className="dashed"/>Gusts</span><span>mph · {weather.mode==='demo'?'illustrative hours':weather.location.tz}</span></div></>;
}
export function HistoryChart({country,metric='annual'}){
 const rows=(country?.[metric]||[]).filter(r=>r[1]!==null).sort((a,b)=>a[0]-b[0]);
 if(!rows.length)return <p className="empty-message">No records for this country and metric in your archive.</p>;
 const W=620,H=158,left=48,right=8,top=14,bottom=30,max=Math.max(...rows.map(r=>r[1]),1)*1.12;
 const band=(W-left-right)/rows.length,y=v=>top+(1-v/max)*(H-top-bottom);
 return <svg className="history-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${country.name}: historical ${metric==='share'?'share of land burned in percent':metric==='perFire'?'average area per wildfire in hectares':'annual burned area in hectares'}`}>
 {[0,1,2,3].map(i=><g key={i}><line x1={left} y1={y(max*i/3)} x2={W-right} y2={y(max*i/3)} stroke="#e2e8df"/><text x={left-7} y={y(max*i/3)+4} textAnchor="end" fill="#768277" fontSize="10">{number(max*i/3)}</text></g>)}
 {rows.map(([year,value],i)=><g key={year}><rect x={left+i*band+band*.15} y={y(value)} width={band*.7} height={y(0)-y(value)} rx="1" fill={year===2024?'#c6d7ae':'#9ec76d'}><title>{`${year}: ${new Intl.NumberFormat("en-US",{maximumFractionDigits:3}).format(value)} ${metric==="share"?"%":"ha"}`}</title></rect>{(rows.length<15||i%2===0)&&<text x={left+(i+.5)*band} y={H-8} textAnchor="middle" fill="#62715f" fontSize="9">{year}</text>}</g>)}
 </svg>;
}
