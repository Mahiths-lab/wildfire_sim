import {LAND_COVER_SOURCE} from './fuel-assessment.mjs';
import {barrierView,barrierDimensions,barrierExportParameters} from './burn-barriers.mjs';
const SERVICE='https://di-nlcd.img.arcgis.com/arcgis/rest/services/USA_NLCD_Annual_LandCover/ImageServer';
const cache=new Map(),pending=new Map();let catalog=null,catalogPending=null,budgetStart=0,budget=0,cooldownUntil=0;
const failure=(error,status,headers={})=>Response.json({error},{status,headers:{'Cache-Control':'no-store',...headers}});
function reply(entry){return new Response(entry.bytes.slice(0),{headers:{'Content-Type':'image/png','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Land-Cover-Year':String(LAND_COVER_SOURCE.year),'X-Land-Cover-Version':LAND_COVER_SOURCE.version}});}
async function rasterId(fetcher,now){
 if(catalog&&catalog.expires>now)return catalog.id;
 if(!catalogPending)catalogPending=(async()=>{
  const response=await fetcher(`${SERVICE}/query?${new URLSearchParams({f:'json',where:`Year=${LAND_COVER_SOURCE.year}`,outFields:'OBJECTID,Year,Version',returnGeometry:'false'})}`,{signal:AbortSignal.timeout(20000)});
  checkRate(response,now);if(!response.ok)throw new Error();
  const text=await response.text();if(text.length>100000)throw new Error();const data=JSON.parse(text),a=data.features?.[0]?.attributes;
  if(data.error||data.features?.length!==1||!Number.isInteger(a?.OBJECTID)||a.Year!==LAND_COVER_SOURCE.year||a.Version!==LAND_COVER_SOURCE.version)throw new Error('Unexpected land-cover source.');
  catalog={id:a.OBJECTID,expires:now+86400000};return catalog.id;
 })().finally(()=>{catalogPending=null;});
 return catalogPending;
}
function checkRate(response,now){if(response.status===429){const seconds=Number(response.headers.get('retry-after'));cooldownUntil=now+Math.max(60000,Math.min(3600000,Number.isFinite(seconds)?seconds*1000:60000));throw new Error('Rate limited.');}}
export async function landCoverGridEndpoint(request,fetcher=fetch,now=Date.now()){
 if(request.method!=='POST')return failure('Land-cover grids require POST.',405);
 const origin=request.headers.get('origin');if(origin&&origin!==new URL(request.url).origin)return failure('Cross-origin request rejected.',403);
 let view;try{const text=await request.text();if(text.length>1000)throw new Error();view=barrierView(JSON.parse(text));}catch{return failure('Supply a valid latitude, longitude, terrain span and aspect ratio.',400);}
 const key=JSON.stringify([view.lat,view.lon,view.spanKm,view.worldHeight/view.worldWidth]),cached=cache.get(key);
 if(cached?.expires>now)return reply(cached);
 if(now<cooldownUntil)return failure('Land-cover provider is rate-limited.',429,{'Retry-After':String(Math.ceil((cooldownUntil-now)/1000))});
 if(now-budgetStart>60000){budgetStart=now;budget=0;}
 try{
  if(!pending.has(key)){
   if(budget>=20)return failure('Too many land-cover grid requests. Retry in one minute.',429,{'Retry-After':'60'});budget++;
   pending.set(key,(async()=>{
    const id=await rasterId(fetcher,now),response=await fetcher(`${SERVICE}/exportImage?${barrierExportParameters(view,id)}`,{signal:AbortSignal.timeout(25000),headers:{Accept:'image/png'}});
    checkRate(response,now);if(!response.ok||response.headers.get('content-type')?.split(';')[0]!=='image/png'||Number(response.headers.get('content-length')||0)>2000000)throw new Error();
    const bytes=await response.arrayBuffer(),p=new Uint8Array(bytes),dv=new DataView(bytes),size=barrierDimensions(view);
    if(bytes.byteLength<45||bytes.byteLength>2000000||![137,80,78,71,13,10,26,10].every((v,i)=>p[i]===v)||dv.getUint32(12)!==0x49484452||dv.getUint32(bytes.byteLength-8)!==0x49454e44||dv.getUint32(16)!==size.width||dv.getUint32(20)!==size.height)throw new Error();
    const entry={bytes,expires:now+86400000};cache.delete(key);cache.set(key,entry);while(cache.size>32)cache.delete(cache.keys().next().value);return entry;
   })().finally(()=>pending.delete(key)));
  }
  return reply(await pending.get(key));
 }catch{return failure(now<cooldownUntil?'Land-cover provider is rate-limited.':'Mapped burn barriers are unavailable. No replacement land classes were generated.',now<cooldownUntil?429:502,now<cooldownUntil?{'Retry-After':String(Math.ceil((cooldownUntil-now)/1000))}:{});}
}
