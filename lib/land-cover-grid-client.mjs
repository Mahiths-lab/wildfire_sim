import {LAND_COVER_SOURCE} from './fuel-assessment.mjs';
import {decodeBurnBarriers} from './burn-barriers.mjs';
const cache=new Map();
export async function loadBurnBarriers(view,signal){
 const cached=cache.get(view.id);if(cached&&Date.now()-cached.loadedAt<86400000)return cached;
 const response=await fetch('/api/land-cover/grid',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({lat:view.lat,lon:view.lon,spanKm:view.spanKm,aspect:view.worldHeight/view.worldWidth}),signal});
 if(!response.ok){const data=await response.json().catch(()=>({}));throw new Error(data.error||'Could not load mapped burn barriers.');}
 if(response.headers.get('X-Land-Cover-Year')!==String(LAND_COVER_SOURCE.year)||response.headers.get('X-Land-Cover-Version')!==LAND_COVER_SOURCE.version)throw new Error('Unexpected burn-barrier source.');
 const bitmap=await createImageBitmap(await response.blob(),{colorSpaceConversion:'none',premultiplyAlpha:'none'});
 try{
  const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(bitmap,0,0);
  const result=decodeBurnBarriers(ctx.getImageData(0,0,bitmap.width,bitmap.height).data,bitmap.width,bitmap.height,view);if(signal?.aborted)throw new DOMException('Aborted','AbortError');
  cache.set(view.id,result);while(cache.size>12)cache.delete(cache.keys().next().value);return result;
 }finally{bitmap.close();}
}
