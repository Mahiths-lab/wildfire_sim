// Decoding and validation for the held-out pilot evaluation files in public/data/pilot/.
// Masks and quantised maps are run-length encoded as [value, count, value, count, ...]
// over a row-major H×W grid. Produced by pipeline/export_app.py.
export const PILOT_SCHEMA='wildfire-pilot-evaluation/v1';

export function decodeRuns(runs,length){
 if(!Array.isArray(runs)||runs.length%2)throw new Error('Invalid run-length data.');
 const out=new Uint8Array(length);let at=0;
 for(let i=0;i<runs.length;i+=2){
  const v=runs[i],n=runs[i+1];
  if(!Number.isInteger(v)||v<0||v>255||!Number.isInteger(n)||n<=0||at+n>length)throw new Error('Invalid run-length data.');
  if(v)out.fill(v,at,at+n);at+=n;
 }
 if(at!==length)throw new Error('Run-length data does not cover the grid.');
 return out;
}
export function decodeBase64Bytes(text,length){
 const bin=typeof atob==='function'?atob(text):Buffer.from(text,'base64').toString('binary');
 if(bin.length!==length)throw new Error('Unexpected raster size.');
 const out=new Uint8Array(length);for(let i=0;i<length;i++)out[i]=bin.charCodeAt(i);return out;
}
export function validateIndex(index){
 if(index?.schema!==PILOT_SCHEMA||!Array.isArray(index.events)||!index.summary?.models)throw new Error('Unexpected pilot evaluation index.');
 return index;
}
export function decodeEvent(raw){
 if(raw?.schema!==PILOT_SCHEMA)throw new Error('Unexpected pilot event file.');
 const [H,W]=raw.shape;if(!Number.isInteger(H)||!Number.isInteger(W)||H<8||W<8||H*W>400000)throw new Error('Unexpected pilot grid.');
 const n=H*W,mask=r=>r==null?null:decodeRuns(r,n);
 return {...raw,H,W,hillshade:decodeBase64Bytes(raw.hillshade,n),water:mask(raw.water),
  frames:raw.frames.map(f=>({...f,observed:mask(f.observed),burned:mask(f.burned),nextObserved:mask(f.nextObserved),nirops:mask(f.nirops),
   forecasts:Object.fromEntries(Object.entries(f.forecasts||{}).map(([k,v])=>[k,mask(v)]))}))};
}
// Per-pair agreement between a binary forecast and an observed mask (both Uint8Array).
export function pairScores(pred,obs,blocked){
 let tp=0,fp=0,fn=0;
 for(let i=0;i<obs.length;i++){if(blocked&&blocked[i])continue;const p=pred[i]>0,o=obs[i]>0;if(p&&o)tp++;else if(p)fp++;else if(o)fn++;}
 return {tp,fp,fn,iou:tp/Math.max(1,tp+fp+fn),areaBias:(tp+fp-(tp+fn))/Math.max(1,tp+fn)};
}
