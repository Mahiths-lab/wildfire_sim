'use client';
export default function CellFuelPanel({enabled,onEnabled,state,buildings,buildingError,onRetry,layer,onLayer}){
 return <section className="cell-fuel-panel" aria-label="Spatial fuel estimates">
  <label><input type="checkbox" checked={enabled} onChange={e=>onEnabled(e.target.checked)}/> Neural cell estimates</label>
  <label>Cell layer <select aria-label="Cell visualization" value={layer} onChange={e=>onLayer(e.target.value)}><option value="fire">Fire</option><option value="fuel">Remaining fuel index</option><option value="moisture">Estimated dead-fuel moisture</option></select></label>
  <div className="cell-front" aria-live="off"><span>Active cells <strong>{state?.activeCells??'—'}</strong></span><span>Mean remaining fuel <output aria-label="Active front fuel">{state?.frontDensity==null?'—':`${state.frontDensity.toFixed(1)}% index`}</output></span><span>Mean dead-fuel moisture <output aria-label="Active front moisture">{state?.frontMoisture==null?'—':`${state.frontMoisture.toFixed(1)}% dry mass`}</output></span></div>
  <p className="fine-print">Cell estimates change with mapped cover, weather and time since ignition. Fuel index is a scenario scale, not measured fuel load. Soil moisture is not live fuel moisture.</p>
  <p className="fine-print">{buildings?`${buildings.bundle.features.length} mapped building footprints · separate structure response; missing materials use an assumed mixed response.`:buildingError||'Loading building footprints…'} {buildingError&&<button className="text-button" onClick={onRetry}>Retry buildings</button>} <a href={buildings?.bundle.source.url||'https://www.openstreetmap.org/copyright'} target="_blank" rel="noreferrer">{buildings?.bundle.source.name||'OpenStreetMap contributors'} · ODbL</a> {buildings?.bundle.note}</p>
  <details><summary>Experimental model limits</summary><p className="fine-print">The neural surrogate was trained on synthetic physical-rule examples, not measured fuel consumption or structure ignition. Building coverage may be incomplete; missing footprints are not inferred from developed land. No urban accuracy or collapse time is established. Point weather is shared across the grid.</p></details>
  {layer!=='fire'&&<p className="cell-layer-legend">{layer==='fuel'?'Remaining fuel index: tan 0% → green 100%':'Estimated dead-fuel moisture: orange 0% → blue 50%+ (dry mass)'}</p>}
 </section>;
}
