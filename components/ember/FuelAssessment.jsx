'use client';
import {useEffect,useMemo,useState} from 'react';
import {assessAreaFuelWeather,makeFuelSamples} from '../../lib/fuel-assessment.mjs';
import {deadFuelMoistureAt} from '../../lib/dead-fuel-moisture.mjs';

const clientCache=new Map(),pending=new Map();
async function requestSamples(path,key){
 const cacheKey=`${path}|${key}`,cached=clientCache.get(cacheKey);if(cached&&cached.expiresAt>Date.now())return cached;
 if(!pending.has(cacheKey)){const promise=fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({coordinates:JSON.parse(key)}),signal:AbortSignal.timeout(25000)}).then(async response=>{const data=await response.json();if(!response.ok)throw new Error(data.error||'Fuel data unavailable.');clientCache.set(cacheKey,data);while(clientCache.size>24)clientCache.delete(clientCache.keys().next().value);return data;});pending.set(cacheKey,promise);promise.finally(()=>pending.delete(cacheKey)).catch(()=>{});}
 return pending.get(cacheKey);
}
const fmt=(v,d=1)=>v==null||!Number.isFinite(v)?'—':v.toFixed(d);
function LandfirePanel({fuels,error,busy,onRetry}){
 if(busy)return <p role="status">Loading LANDFIRE fuel model and canopy samples…</p>;
 if(error)return <p role="alert" className="form-error">{error} <button className="text-button" onClick={onRetry}>Retry LANDFIRE</button></p>;
 if(!fuels)return null;
 return <div className="landfire-fuels"><h3>Mapped fuels · LANDFIRE {fuels.source.version}</h3>
  <p className="fuel-summary"><strong>{fuels.groups.map(g=>`${g.label} ${g.count}/9`).join(' · ')}</strong></p>
  {fuels.meanAssignedLoadKgM2&&<p>Assigned surface fuel load (mean of {fuels.burnableSamples} burnable points): <strong>{fmt(fuels.meanAssignedLoadKgM2.total,2)} kg/m²</strong> dry mass · dead {fmt(fuels.meanAssignedLoadKgM2.dead,2)} · live {fmt(fuels.meanAssignedLoadKgM2.live,2)} · 1-h dead {fmt(fuels.meanAssignedLoadKgM2.oneHour,2)} kg/m²</p>}
  <div className="table-wrap"><table className="landfire-table"><caption>Nine sample points · 30 m LANDFIRE pixels</caption><thead><tr><th>Fuel model <small>(assigned class)</small></th><th>Surface load kg/m² <small>(table parameter)</small></th><th>Bed depth m</th><th>Canopy cover % <small>(modelled)</small></th><th>Canopy height m</th><th>Base height m</th><th>Bulk density kg/m³</th></tr></thead><tbody>{fuels.samples.map((s,i)=><tr key={i}><td>{s.fuelModel.label}</td><td>{s.fuelModel.burnable?fmt(s.fuelModel.totalKgM2,2):s.fuelModel.burnable===false?'0 (non-burnable)':'—'}</td><td>{s.fuelModel.burnable?fmt(s.fuelModel.depthM,2):'—'}</td><td>{fmt(s.canopyCoverPct,0)}</td><td>{fmt(s.canopyHeightM)}</td><td>{fmt(s.canopyBaseHeightM)}</td><td>{fmt(s.canopyBulkDensityKgM3,2)}</td></tr>)}</tbody></table></div>
  <p className="fine-print">{fuels.interpretation} {fuels.source.note} Canopy bulk density and base height are 0 where LANDFIRE maps no forest canopy.</p></div>;
}
export default function FuelAssessment({selected,bundle,timestamp,clock,onUseMoisture}){
 const [widthKm,setWidthKm]=useState(1),[loaded,setLoaded]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[retry,setRetry]=useState(0);
 const [lf,setLf]=useState(null),[lfError,setLfError]=useState(''),[lfBusy,setLfBusy]=useState(false),[lfRetry,setLfRetry]=useState(0);
 const key=useMemo(()=>{try{return JSON.stringify(makeFuelSamples(selected,widthKm));}catch{return '';}},[selected.lat,selected.lon,widthKm]);
 useEffect(()=>{if(!key)return;let canceled=false;setLoaded(null);setBusy(true);setError('');const timer=setTimeout(()=>{requestSamples('/api/land-cover',key).then(data=>{if(!canceled)setLoaded({key,data});}).catch(e=>{if(!canceled)setError(e.message);}).finally(()=>{if(!canceled)setBusy(false);});},650);return()=>{canceled=true;clearTimeout(timer);};},[key,retry]);
 useEffect(()=>{if(!key)return;let canceled=false;const timer=setTimeout(()=>{setLfBusy(true);setLfError('');requestSamples('/api/landfire',key).then(data=>{if(!canceled)setLf({key,data});}).catch(e=>{if(!canceled)setLfError(e.message);}).finally(()=>{if(!canceled)setLfBusy(false);});},700);return()=>{canceled=true;clearTimeout(timer);};},[key,lfRetry]);
 const cover=loaded?.key===key?loaded.data:null,fuels=lf?.key===key?lf.data:null,assessment=useMemo(()=>assessAreaFuelWeather(cover,bundle,timestamp,clock),[cover,bundle,timestamp,clock]);
 const location=bundle?.locations?.[0],aligned=location&&Math.abs(location.requested.lat-selected.lat)<1e-5&&Math.abs(location.requested.lon-selected.lon)<1e-5;
 const dfm=useMemo(()=>aligned?deadFuelMoistureAt(location,timestamp):null,[aligned,location,timestamp]);
 function download(){const content={...assessment,sampling:{widthKm,heightKm:widthKm,method:'3 × 3 sparse point grid; not area percentages'},samples:cover.samples,landfire:fuels,deadFuelMoisture:dfm};const url=URL.createObjectURL(new Blob([JSON.stringify(content,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='wildfire-sim-fuel-weather-context.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 return <section className="fuel-assessment" aria-label="Area fuel and flammability context"><div className="fuel-assessment-heading"><div><h2>Area fuels & burning conditions</h2><p>Mapped land cover, LANDFIRE fuel models, modelled dead fuel moisture and location-matched weather. Flammability remains unquantified.</p></div><label>Sample window<select aria-label="Fuel sample window" value={widthKm} onChange={e=>setWidthKm(Number(e.target.value))}>{[1,2,5].map(n=><option key={n} value={n}>{n} × {n} km</option>)}</select></label></div>
 {busy&&<p role="status">Loading nine land-cover samples around the selected point…</p>}{error&&<p role="alert" className="form-error">{error} <button className="text-button" onClick={()=>setRetry(n=>n+1)}>Retry land cover</button></p>}
 {assessment&&<><p className="fuel-summary"><strong>{assessment.materialSummary}</strong></p><ul>{assessment.landCover.counts.map(row=><li key={row.label}>{row.label}: {row.count} / 9 sample points</li>)}</ul><p className="fine-print">{cover.source.version} · 30 m source pixels · nine sparse points across {widthKm} × {widthKm} km, not a complete fuel map or vegetation area percentage. Historical land cover can have changed.</p></>}
 <LandfirePanel fuels={fuels} error={lfError} busy={lfBusy} onRetry={()=>setLfRetry(n=>n+1)}/>
 <div className="dead-fuel-moisture"><h3>Dead fuel moisture · modelled estimate</h3>
  {!aligned?<p className="fine-print">Load weather for this point to estimate dead fuel moisture.</p>:dfm?<><p>1-hour fuels <strong>{fmt(dfm.oneHourPct)}%</strong> · 10-hour fuels <strong>{fmt(dfm.tenHourPct)}%</strong> of dry mass · equilibrium {fmt(dfm.emcPct)}% <small>({new Date(dfm.timestamp*1000).toLocaleString()} · {dfm.spinupHours} h of weather history)</small></p>
   <p className="fine-print">{dfm.method}. {dfm.caveat} Atmospheric humidity and soil water above are separate quantities.</p>
   {onUseMoisture&&dfm.tenHourPct!=null&&<button className="outline-button" onClick={()=>onUseMoisture(dfm.tenHourPct,dfm.timestamp)}>Set simulation fuel moisture to this 10-h estimate</button>}</>:<p className="fine-print">Hourly temperature or humidity is missing; no estimate generated.</p>}
 </div>
 {assessment&&<><p><strong>{assessment.weatherStatus}</strong>{assessment.weather?` · ${assessment.weather.kind==='forecast'?'Forecast':'Current modeled estimate'} · ${assessment.weather.validAt}`:''}</p><p className="fine-print">Humidity, vapor pressure deficit, recent rain, soil moisture, temperature and wind are shown above for the selected weather time. They describe the environment; soil water is not fuel moisture.</p><p><strong>Flammability: not quantified.</strong> {assessment.flammability.reason}</p><p className="fine-print">Stock-video labels are kept out of this geographic assessment. Developed cover and wetlands can burn; this panel does not identify a safe area.</p><button className="outline-button" onClick={download}>Export fuel + weather context (JSON)</button> <button className="text-button" disabled={busy} onClick={()=>{setRetry(n=>n+1);setLfRetry(n=>n+1);}}>Refresh fuel data</button></>}
 <p className="weather-credits"><a href="https://www.usgs.gov/centers/eros/science/annual-national-land-cover-database" target="_blank" rel="noreferrer">Land cover: USGS Annual NLCD</a> · served by Esri Living Atlas · <a href="https://landfire.gov/" target="_blank" rel="noreferrer">Fuels: LANDFIRE</a> (U.S. DOI / USDA) · Scott & Burgan (2005) fuel-model parameters · CONUS coverage.</p></section>;
}
