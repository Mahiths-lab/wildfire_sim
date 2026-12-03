'use client';
import {compass,sampleWeather,DURATION_OPTIONS} from '../../lib/fire-model.mjs';
import {kphToMph,mphToKph,cToF,fToC} from '../../lib/units.mjs';
import {Icon} from './Icons';

function ConditionSlider({label,value,unit,min,max,onChange,low,high,icon,disabled=false}){
 return <div className="condition-slider"><label><span><Icon name={icon} size={14}/>{label}</span><strong>{Math.round(value)} <small>{unit}</small></strong></label><input aria-label={label} type="range" min={min} max={max} value={Math.round(value)} disabled={disabled} onChange={e=>onChange(Number(e.target.value))}/><div className="slider-extents"><span>{low}</span><span>{high}</span></div></div>;
}
const hoursLabel=m=>m<60?`${m} min`:`${m/60} h`;
export default function SimulationControls({weather,minute,running,onRun,onReset,speed,onSpeed,blocked,density,onDensity,moisture,onMoisture,onWeather,cellEnabled,onCellEnabled,locked=false,lockedNote='',duration,onDuration}){
 const wind=sampleWeather(weather,minute),source=weather.source==='Manual scenario'?'SCENARIO':weather.mode==='demo'?'DEMO':weather.source==='Open-Meteo'?'MODELED':'LIVE';
 return <aside className="condition-sidebar" aria-label="Simulation conditions">
  <div className="conditions-title"><span><small>01</small> {locked?'Current conditions':'Set the conditions'}</span><span className="source-tag">{locked?'REAL-TIME':source}</span></div>
  <div className="conditions-body">
   <div className="conditions-subtitle"><span>WEATHER CONDITIONS</span><span>{locked?'Live, not adjustable':'Adjust for a scenario'}</span></div>
   <ConditionSlider label="Wind speed" disabled={locked} value={kphToMph(wind.windKph)} unit="mph" min={0} max={50} low="Calm" high="Strong" icon="wind" onChange={v=>onWeather('windKph',mphToKph(v))}/>
   <ConditionSlider label="Humidity" disabled={locked} value={wind.humidity} unit="%" min={0} max={100} low="Dry" high="Humid" icon="droplet" onChange={v=>onWeather('humidity',v)}/>
   <ConditionSlider label="Temperature" disabled={locked} value={cToF(wind.tempC)} unit="°F" min={14} max={122} low="Cool" high="Hot" icon="sun" onChange={v=>onWeather('tempC',fToC(v))}/>
   <div className="direction-condition"><span>↗ Wind from</span><strong>{compass(wind.windDegree)} <small>{Math.round(wind.windDegree)}°</small></strong></div>
   <input className="direction-slider" aria-label="Wind direction" type="range" min={0} max={359} disabled={locked} value={wind.windDegree} onChange={e=>onWeather('windDegree',Number(e.target.value))}/>
   <div className="scenario-note"><Icon name="fire" size={16}/><div>{locked?<><strong>Real-time conditions</strong><span>{lockedNote||'Current modeled weather and forecast for this location, with modeled dead-fuel moisture. Refreshes every 15 minutes. Use Sandbox to change conditions.'}</span></>:<><strong>{source==='SCENARIO'?'Custom weather scenario':source==='DEMO'?'Demonstration conditions':'Weather connected'}</strong><span>{source==='SCENARIO'?'Edited values are hypothetical, not live readings.':'Adjusting a slider creates a hypothetical scenario.'}</span></>}</div></div>
   <details className="fuel-initial-settings" open={locked||undefined}><summary>Fuel & moisture</summary><label>Initial fuel scenario scale <strong>{density}%</strong></label><input aria-label="Fuel density" type="range" min="0" max="100" disabled={locked} value={density} onChange={e=>onDensity(Number(e.target.value))}/><label>Initial dead-fuel moisture <strong>{moisture}%</strong></label><input aria-label="Fuel moisture" type="range" min="0" max="100" disabled={locked} value={moisture} onChange={e=>onMoisture(Number(e.target.value))}/><label className="cell-switch"><input aria-label="Neural cell estimates" type="checkbox" checked={cellEnabled} onChange={e=>onCellEnabled(e.target.checked)}/> Neural cell estimates</label></details>
  </div>
  <div className="conditions-playback"><div><span>RUN LENGTH</span><select aria-label="Run length" value={duration} onChange={e=>onDuration(Number(e.target.value))}>{DURATION_OPTIONS.map(v=><option key={v} value={v}>{hoursLabel(v)}</option>)}</select><span>SPEED</span><select aria-label="Playback speed" value={speed} onChange={e=>onSpeed(Number(e.target.value))}>{[1,2,5,10,30,60].map(v=><option key={v} value={v}>{v} min/s</option>)}</select></div><div className="start-controls"><button className="primary-button play-button" disabled={Boolean(blocked)} onClick={onRun}><Icon name={running?'pause':'play'} size={14}/>{running?'Pause simulation':minute>=duration?'Run again':'Run simulation'}</button><button className="icon-button" aria-label="Reset simulation" onClick={onReset}><Icon name="reset" size={15}/></button></div><p>{locked?`Elapsed ${hoursLabel(Math.round(minute))} of ${hoursLabel(duration)}.`:'Change a condition. Explore another outcome.'}</p></div>
 </aside>;
}
