'use client';
import {useEffect,useRef,useState} from 'react';
import {blendMaterialResponse} from '../../lib/forest-ml.mjs';

export default function ForestMLPanel({active,onStart,onContribution,onBaseline,onCancel}){
 const [result,setResult]=useState(null),[busy,setBusy]=useState(false),[status,setStatus]=useState(''),[error,setError]=useState('');
 const worker=useRef(null),mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;worker.current?.terminate();onCancel?.();};},[onCancel]);
 async function start(){
  setBusy(true);setError('');setStatus('Preparing forest inference…');
  try{
   let inference=result;
   if(!inference){inference=await new Promise((resolve,reject)=>{
    const job=new Worker('/ml/forest-ml.worker.mjs',{type:'module'});worker.current=job;
    const timer=setTimeout(()=>{job.terminate();reject(new Error('CNN initialization timed out. Retry to load the local model.'));},60000);
    job.onmessage=event=>{const message=event.data;if(message.type==='progress'){if(mounted.current)setStatus(message.message);}else if(message.type==='ready'){clearTimeout(timer);job.terminate();worker.current=null;resolve(message.result);}else if(message.type==='error'){clearTimeout(timer);job.terminate();worker.current=null;reject(new Error(message.message));}};
    job.onerror=()=>{clearTimeout(timer);job.terminate();worker.current=null;reject(new Error('The browser could not run the forest model worker.'));};job.postMessage({type:'initialize'});
   });if(mounted.current)setResult(inference);}
   if(!mounted.current)return;
   setStatus('Loading current forest weather and verifying mapped forest cover…');
   await onStart({...inference,...blendMaterialResponse(inference.rawRatio,25)});
   if(mounted.current)setStatus('Forest hybrid ready. Press Run simulation or move the time slider.');
  }catch(e){if(mounted.current){setError(e.message);setStatus('');}}finally{if(mounted.current)setBusy(false);}
 }
 return <section className="forest-ml-panel" aria-label="Forest ML integration"><div className="forest-ml-heading"><div><h2>Forest ML · experimental hybrid</h2><p>Forested-area fallback: no urban fire-spread training examples are available.</p></div><div className="forest-ml-actions"><button className="primary-button" onClick={start} disabled={busy}>{busy?'Loading forest ML…':active?'Reload forest ML scenario':'Load forest ML scenario'}</button>{active&&<button className="outline-button" onClick={onBaseline}>Use weather baseline</button>}</div></div>
 {status&&<p role="status">{!active&&result&&!busy&&!error?'Weather baseline active. The CNN modifier is not applied.':status}</p>}{error&&<p className="form-error" role="alert">{error} This attempt did not change the current scenario.</p>}
 {active&&<><div className="forest-ml-metrics"><span>Actual CNN inference <strong>ONNX · browser CPU</strong></span><span>Material response <strong>{active.rawRatio.toFixed(3)}× reference</strong></span><span>Applied hybrid modifier <strong data-testid="ml-factor">{active.factor.toFixed(3)}× baseline speed</strong></span></div><label className="ml-contribution" htmlFor="ml-contribution">CNN contribution: {active.contributionPercent}% · baseline contribution: {100-active.contributionPercent}%<input id="ml-contribution" aria-label="CNN contribution" type="range" min="0" max="100" step="5" value={active.contributionPercent} onChange={e=>onContribution(Number(e.target.value))}/></label><p className="fine-print">The CNN currently returns zero growth response for the uniform-forest input. At 100% CNN contribution, new propagation stops. The default 25% blend is an explicit experiment setting, not a learned confidence weight.</p><p className="fine-print">A uniform forest CNN response is assumed on mapped land. A separate NLCD raster blocks water, ice / snow and unknown cells; these barriers are not learned by the CNN. Roads, individual trees, structures, embers and building-to-building spread are not mapped or modeled. Weather and real elevation affect the existing geographic solver; they are not inputs learned by this CNN.</p></>}
 {active?.forestEvidence&&<p className="fine-print">Forest preset verified: {active.forestEvidence.forestSamples}/{active.forestEvidence.totalSamples} sparse points in a 1 km window map to forest in {active.forestEvidence.year} USGS NLCD. This does not map every fuel cell across the displayed area.</p>}
 <details><summary>Model data, coupling and limitations</summary><p>The checkpoint trained for 100 epochs on seven adjacent forest-fire frame pairs, five with changing hot areas. Material inputs were automatic, unreviewed box-confidence maps. Urban structure spread and real-world movement accuracy have not been validated.</p><p>This mode uses a ratio of the CNN’s uniform-tree and unknown-material growth responses. That ratio is capped at 2×, then blended with the baseline using the visible contribution slider. There is no lower speed floor hiding a zero response. The ratio is not a calibrated conversion from image pixels to meters.</p><p>The original CNN-only recorded-scene rollout cools from 29 active pixels to zero over 60 model seconds. This is evidence of a weak model, not a validated spreading-fire forecast. Geographic movement in this hybrid comes from the existing exploratory wind, fuel and slope solver.</p><figure><img src="/models/forest-cnn/forest-scene.webp" alt="Actual prescribed forest-fire training frame from IGNITE; this is not imagery of the selected map location" width="320" height="256"/><figcaption>Actual training frame · separate from the California map preset.</figcaption></figure><a href="https://github.com/Ding-Research-Lab/IGNITE" target="_blank" rel="noreferrer">IGNITE / Ding Research Lab · CC BY 4.0</a> · <a href="/models/forest-cnn/model-card.json" download>Download model card</a></details></section>;
}
