'use client';
import {compass,sampleWeather,MAX_MINUTES} from '../../lib/fire-model.mjs';
import {Icon} from './Icons';

function ConditionSlider({label,value,unit,min,max,onChange,low,high,icon}){
 return <div className="condition-slider"><label><span><Icon name={icon} size={14}/>{label}</span><strong>{Math.round(value)} <small>{unit}</small></strong></label><input aria-label={label} type="range" min={min} max={max} value={value} onChange={e=>onChange(Number(e.target.value))}/><div className="slider-extents"><span>{low}</span><span>{high}</span></div></div>;
}
export default function SimulationControls({weather,minute,running,onRun,onReset,speed,onSpeed,blocked,density,onDensity,moisture,onMoisture,onWeather,onForest,cellEnabled,onCellEnabled}){
 const wind=sampleWeather(weather,minute),source=weather.source==='Manual scenario'?'SCENARIO':weather.mode==='demo'?'DEMO':weather.source==='Open-Meteo'?'MODELED':'LIVE';
 return <aside className="condition-sidebar" aria-label="Simulation conditions">
  <div className="conditions-title"><span><small>01</small> Set the conditions</span><span className="source-tag">{source}</span></div>
  <div className="conditions-body">
   <label className="terrain-choice"><span><Icon name="terrain" size={14}/>Terrain & vegetation</span><select aria-label="Terrain preset" value="current" onChange={e=>{if(e.target.value==='forest')onForest();}}><option value="current">Mapped local terrain</option><option value="forest">Explore Foresthill forest</option></select></label>
   <p className="condition-description">Real elevation, mapped land cover and available building footprints.</p>
   <div className="conditions-subtitle"><span>WEATHER CONDITIONS</span><span>Adjust for a scenario</span></div>
   <ConditionSlider label="Wind speed" value={wind.windKph} unit="km/h" min={0} max={80} low="Calm" high="Strong" icon="wind" onChange={v=>onWeather('windKph',v)}/>
   <ConditionSlider label="Humidity" value={wind.humidity} unit="%" min={0} max={100} low="Dry" high="Humid" icon="droplet" onChange={v=>onWeather('humidity',v)}/>
   <ConditionSlider label="Temperature" value={wind.tempC} unit="°C" min={-10} max={50} low="Cool" high="Hot" icon="sun" onChange={v=>onWeather('tempC',v)}/>
   <div className="direction-condition"><span>↗ Wind from</span><strong>{compass(wind.windDegree)} <small>{Math.round(wind.windDegree)}°</small></strong></div>
   <input className="direction-slider" aria-label="Wind direction" type="range" min={0} max={359} value={wind.windDegree} onChange={e=>onWeather('windDegree',Number(e.target.value))}/>
   <div className="scenario-note"><Icon name="fire" size={16}/><div><strong>{source==='SCENARIO'?'Custom weather scenario':source==='DEMO'?'Demonstration conditions':'Weather connected'}</strong><span>{source==='SCENARIO'?'Edited values are hypothetical, not live readings.':'Adjusting a slider creates a hypothetical scenario.'}</span></div></div>
   <details className="fuel-initial-settings"><summary>Fuel & moisture</summary><label>Initial fuel scenario scale <strong>{density}%</strong></label><input aria-label="Fuel density" type="range" min="0" max="100" value={density} onChange={e=>onDensity(Number(e.target.value))}/><label>Initial dead-fuel moisture <strong>{moisture}%</strong></label><input aria-label="Fuel moisture" type="range" min="0" max="100" value={moisture} onChange={e=>onMoisture(Number(e.target.value))}/><label className="cell-switch"><input aria-label="Neural cell estimates" type="checkbox" checked={cellEnabled} onChange={e=>onCellEnabled(e.target.checked)}/> Neural cell estimates</label></details>
  </div>
  <div className="conditions-playback"><div><span>SIMULATION SPEED</span><select aria-label="Playback speed" value={speed} onChange={e=>onSpeed(Number(e.target.value))}>{[1,2,5,10].map(v=><option key={v} value={v}>{v}×</option>)}</select></div><div className="start-controls"><button className="primary-button play-button" disabled={Boolean(blocked)} onClick={onRun}><Icon name={running?'pause':'play'} size={14}/>{running?'Pause simulation':minute>=MAX_MINUTES?'Run again':'Run simulation'}</button><button className="icon-button" aria-label="Reset simulation" onClick={onReset}><Icon name="reset" size={15}/></button></div><p>Change a condition. Explore another outcome.</p></div>
 </aside>;
}
