'use client';
import {useEffect,useMemo,useRef,useState} from 'react';
import {decodeEvent,pairScores,validateIndex} from '../../lib/pilot-data.mjs';

const MODEL_LABELS={persistence:'Persistence (no growth)',app_solver_as_is_24h:'Existing app solver, as-is (24 h)',app_solver_fitted_horizon:'Existing app solver, fitted horizon',rothermel:'Rothermel physics baseline',logistic_all:'Logistic regression (all inputs)',cnn_all:'CNN (all inputs)',cnn_all_plus_physics:'CNN + Rothermel prior'};
const FORECASTS={persistence:'Persistence',app:'Existing app solver (fitted horizon)',rothermel:'Rothermel physics baseline',cnn:'CNN (all inputs)'};
const pct=v=>v==null||!Number.isFinite(v)?'—':(v*100).toFixed(1);
const num=(v,d=3)=>v==null||!Number.isFinite(v)?'—':v.toFixed(d);
const ci=c=>c?` [${num(c[0])}–${num(c[1])}]`:'';

function EventCanvas({event,frame,model}){
 const ref=useRef(null);
 useEffect(()=>{
  const c=ref.current;if(!c||!event||!frame)return;
  const {H,W}=event;c.width=W;c.height=H;const ctx=c.getContext('2d'),img=ctx.createImageData(W,H),d=img.data;
  const forecast=model==='persistence'?frame.observed:frame.forecasts[model];
  for(let i=0;i<H*W;i++){
   let r=event.hillshade[i],g=r,b=r;
   if(event.water?.[i]){r=150;g=185;b=215;}
   if(frame.burned[i]){r=r*0.55;g=g*0.5;b=b*0.5;}                         // detected before day t (observation)
   if(forecast?.[i]&&!frame.nextObserved[i]){r=250;g=170;b=60;}            // forecast only
   if(frame.nextObserved[i]&&!forecast?.[i]){r=200;g=20;b=40;}             // observed only (missed)
   if(frame.nextObserved[i]&&forecast?.[i]){r=120;g=40;b=160;}             // forecast and observed
   if(frame.nirops?.[i]){const x=i%W,y=(i/W)|0,edge=[[1,0],[-1,0],[0,1],[0,-1]].some(([dx,dy])=>{const xx=x+dx,yy=y+dy;return xx<0||yy<0||xx>=W||yy>=H||!frame.nirops[yy*W+xx];});if(edge){r=20;g=90;b=230;}}
   d[i*4]=r;d[i*4+1]=g;d[i*4+2]=b;d[i*4+3]=255;
  }
  ctx.putImageData(img,0,0);
 },[event,frame,model]);
 return <canvas ref={ref} className="pilot-canvas" role="img" aria-label="Held-out fire: observed detections, forecast and perimeter"/>;
}

export default function PilotEvaluation(){
 const [index,setIndex]=useState(null),[error,setError]=useState(''),[eventId,setEventId]=useState(''),[event,setEvent]=useState(null),[frameIndex,setFrameIndex]=useState(0),[model,setModel]=useState('cnn'),[eventError,setEventError]=useState('');
 useEffect(()=>{fetch('/data/pilot/index.json').then(r=>{if(!r.ok)throw new Error('The pilot evaluation has not been exported in this checkout.');return r.json();}).then(v=>{validateIndex(v);setIndex(v);setEventId(v.events[0]?.id||'');}).catch(e=>setError(e.message));},[]);
 useEffect(()=>{if(!eventId||!index)return;const meta=index.events.find(e=>e.id===eventId);let canceled=false;fetch(`/data/pilot/${meta.file}`).then(r=>{if(!r.ok)throw new Error('Event file missing.');return r.json();}).then(raw=>{if(!canceled){const ev=decodeEvent(raw);setEventError('');setEvent(ev);setFrameIndex(Math.min(ev.frames.length-1,Math.floor(ev.frames.length/3)));}}).catch(e=>{if(!canceled)setEventError(e.message);});return()=>{canceled=true;};},[eventId,index]);
 const shown=event?.id===eventId?event:null,frame=shown?.frames[frameIndex];
 const pair=useMemo(()=>{if(!frame)return null;const f=model==='persistence'?frame.observed:frame.forecasts[model];return f?pairScores(f,frame.nextObserved,shown.water):null;},[frame,model,shown]);
 if(error)return <div className="empty-page"><h1>Model evaluation</h1><p>{error}</p><p className="fine-print">Run the pipeline and <code>python -m pipeline.export_app</code> to create it.</p></div>;
 if(!index)return <div className="empty-page"><h1>Model evaluation</h1><p>Loading held-out results…</p></div>;
 const s=index.summary,models=Object.entries(s.models);
 return <div className="pilot-page">
  <div className="section-heading"><div><h1>Held-out fire evaluation.</h1><p>Daily 375 m next-day forecasts for California fires that no model saw during training ({s.events.test} test events from 2021; trained on {s.events.train} events from 2018–2020, {s.events.val} for validation).</p></div></div>
  <div className="model-warning"><p>Research evaluation of daily, 375 m satellite-detection forecasts. It is not an operational fire forecast, does not resolve individual streets or minutes, and must not be used for evacuation or safety decisions.</p></div>
  <section className="pilot-section"><h2>Replay a held-out fire</h2>
   <div className="pilot-controls"><label>Event<select value={eventId} onChange={e=>setEventId(e.target.value)}>{index.events.map(e=>(<option key={e.id} value={e.id}>{e.label}</option>))}</select></label>
    <label>Forecast shown<select value={model} onChange={e=>setModel(e.target.value)}>{Object.entries(FORECASTS).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
    {shown&&<label className="pilot-day">Issued end of {frame?.day} → valid {frame?.nextDay}<input type="range" min="0" max={shown.frames.length-1} value={frameIndex} onChange={e=>setFrameIndex(Number(e.target.value))} aria-label="Forecast day"/></label>}</div>
   {eventError&&<p className="form-error">{eventError}</p>}
   {shown&&frame?<div className="pilot-view"><EventCanvas event={shown} frame={frame} model={model}/>
    <div className="pilot-legend"><p><i className="k-burned"/>Detected before the forecast day <small>(observation · VIIRS)</small></p><p><i className="k-hit"/>Forecast and detected next day</p><p><i className="k-miss"/>Detected next day, not forecast <small>(observation)</small></p><p><i className="k-false"/>Forecast, not detected <small>(forecast)</small></p><p><i className="k-nirops"/>NIROPS infrared perimeter, next night <small>(observation · interpreted)</small></p><p><i className="k-water"/>Water barrier <small>(LANDFIRE NB8 majority)</small></p>
     {pair&&<p className="pilot-pair">This day: IoU {num(pair.iou)} · area bias {pct(pair.areaBias)}% · {pair.tp+pair.fn} detected pixels next day</p>}
     <p className="fine-print">{shown.label}. Grid {shown.W} × {shown.H} cells of ≈{num(Math.sqrt(shown.pixelAreaKm2)*1000,0)} m (UTM 10N, north approximately up). Corners: {shown.cornersLonLat.map(c=>`${c[1].toFixed(2)}, ${c[0].toFixed(2)}`).join(' · ')}. Fire detections are thermal hotspots and can miss fire under cloud or smoke; empty days can be unobserved, not extinguished.</p></div></div>:!eventError&&<p>Loading event…</p>}
  </section>
  <section className="pilot-section"><h2>Next-day results on held-out 2021 events</h2>
   <div className="table-wrap"><table><thead><tr><th>Model</th><th>AP, all detections</th><th>IoU</th><th>Area bias</th><th>AP, new growth only</th><th>IoU, new growth</th><th>NIROPS footprint IoU</th></tr></thead><tbody>{models.map(([k,m])=><tr key={k}><td>{MODEL_LABELS[k]||k}</td><td>{num(m.test.ap)}{ci(m.ci?.ap95)}</td><td>{num(m.test.iou)}</td><td>{pct(m.test.areaBias)}%</td><td>{num(m.testNew.ap)}{ci(m.ciNew?.ap95)}</td><td>{num(m.testNew.iou)}</td><td>{num(m.perimeter?.nirops?.footprintIoU)}</td></tr>)}</tbody></table></div>
   <p className="fine-print">AP = average precision (threshold-free). IoU/area bias use a threshold chosen on validation events (fitted horizon for the physics models). “New growth” scores only pixels outside the area already detected by the forecast day, where persistence cannot score. Brackets: 95% event-cluster bootstrap intervals over {s.events.test} test events. Base rate for new growth: {num(s.models.persistence?.testNew?.baseRate,4)}. {s.notes?.metrics}</p>
  </section>
  {s.ablations&&Object.keys(s.ablations).length>0&&<section className="pilot-section"><h2>Which inputs help? (CNN feature ablations)</h2><div className="table-wrap"><table><thead><tr><th>Inputs used in training</th><th>AP, all</th><th>AP, new growth</th><th>IoU</th></tr></thead><tbody>{Object.entries(s.ablations).map(([k,a])=><tr key={k}><td>{k}</td><td>{num(a.testAP)}{ci(a.ci?.ap95)}</td><td>{num(a.testNewAP)}{ci(a.ciNew?.ap95)}</td><td>{num(a.testIoU)}</td></tr>)}</tbody></table></div><p className="fine-print">{s.notes?.ablations}</p></section>}
  {s.rollout&&<section className="pilot-section"><h2>Multi-day rollouts</h2><div className="table-wrap"><table><thead><tr><th>Model</th>{[1,2,3].map(d=><th key={d}>Day {d}: new-area IoU / bias</th>)}</tr></thead><tbody>{Object.entries(s.rollout).filter(([k])=>!k.startsWith('_')).map(([k,r])=><tr key={k}><td>{MODEL_LABELS[k]||k}</td>{[1,2,3].map(d=>{const x=r[`day${d}`];return <td key={d}>{num(x?.newBurnIoU)} / {pct(x?.newBurnAreaBias)}%</td>;})}</tr>)}</tbody></table></div><p className="fine-print">{s.rollout._note}</p></section>}
  {s.observationAgreement&&<section className="pilot-section"><h2>How well do the observations agree?</h2><div className="table-wrap"><table><thead><tr><th>Perimeter source</th><th>Days</th><th>Events</th><th>IoU with VIIRS detections</th><th>Detection / perimeter area</th></tr></thead><tbody>{Object.entries(s.observationAgreement).filter(([k])=>!k.startsWith('_')).map(([k,o])=><tr key={k}><td>{k.toUpperCase()}</td><td>{o.days}</td><td>{o.events}</td><td>{num(o.iou)}</td><td>{num(o.detectionToPerimeterAreaRatio,2)}</td></tr>)}</tbody></table></div><p className="fine-print">{s.observationAgreement._note}</p></section>}
  {s.moisture&&<section className="pilot-section"><h2>Dead fuel moisture checks (separate from spread)</h2><div className="table-wrap"><table><thead><tr><th>Comparison</th><th>MAE (% dry mass)</th><th>Bias</th><th>r</th><th>Events</th></tr></thead><tbody>{Object.entries(s.moisture).filter(([k])=>!k.startsWith('_')).map(([k,m])=><tr key={k}><td>{k}</td><td>{num(m.maePct,2)}</td><td>{num(m.biasPct,2)}</td><td>{num(m.r,2)}</td><td>{m.events}</td></tr>)}</tbody></table></div><p className="fine-print">{s.moisture._note}</p></section>}
  <section className="pilot-section"><h2>What is supervised, and what is assumed</h2><ul className="pilot-notes">{(s.notes?.supervision||[]).map((n,i)=><li key={i}>{n}</li>)}</ul><p className="fine-print">Sources: {index.sources.join(' · ')}</p></section>
 </div>;
}
