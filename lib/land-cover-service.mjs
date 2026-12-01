import {isCoordinate} from './open-meteo-data.mjs';
import {LAND_COVER_SOURCE,normalizeLandCover} from './fuel-assessment.mjs';
const SERVICE='https://di-nlcd.img.arcgis.com/arcgis/rest/services/USA_NLCD_Annual_LandCover/ImageServer/getSamples';
const cache=new Map(),pending=new Map();let cooldownUntil=0,budgetStart=0,budget=0;
export async function landCoverEndpoint(request,fetcher=fetch,now=Date.now()){
 const reply=(value,status=200,headers={})=>Response.json(value,{status,headers:{'Cache-Control':'no-store',...headers}});
 if(request.method!=='POST')return reply({error:'Land cover requires POST.'},405);
 const origin=request.headers.get('origin');if(origin&&origin!==new URL(request.url).origin)return reply({error:'Cross-origin request rejected.'},403);
 let points;try{const text=await request.text();if(text.length>5000)throw new Error();points=JSON.parse(text).coordinates;if(!Array.isArray(points)||points.length!==9||!points.every(isCoordinate))throw new Error();}catch{return reply({error:'Supply nine valid sample coordinates.'},400);}
 const key=JSON.stringify(points.map(p=>({lat:p.lat,lon:p.lon}))),cached=cache.get(key);
 if(cached&&cached.expiresAt>now)return reply({...cached,cacheHit:true});
 if(now<cooldownUntil)return reply({error:'Land-cover provider is rate-limited; retry later.'},429,{'Retry-After':String(Math.ceil((cooldownUntil-now)/1000))});
 if(now-budgetStart>60000){budgetStart=now;budget=0;}
 try{
  if(!pending.has(key)){
   if(budget>=20)return reply({error:'Too many land-cover requests; retry in one minute.'},429,{'Retry-After':'60'});budget++;
   pending.set(key,(async()=>{
    const query=new URLSearchParams({f:'json',geometry:JSON.stringify({points:points.map(p=>[p.lon,p.lat]),spatialReference:{wkid:4326}}),geometryType:'esriGeometryMultipoint',returnFirstValueOnly:'true',outFields:'Year,Version,Name',renderingRule:JSON.stringify({rasterFunction:'None'}),mosaicRule:JSON.stringify({mosaicMethod:'esriMosaicAttribute',where:`Year=${LAND_COVER_SOURCE.year}`,sortField:'Year',ascending:false})});
    const response=await fetcher(`${SERVICE}?${query}`,{signal:AbortSignal.timeout(20000),headers:{Accept:'application/json'}});
    if(response.status===429){const delay=Number(response.headers.get('retry-after'));cooldownUntil=now+Math.max(60000,Math.min(3600000,Number.isFinite(delay)?delay*1000:60000));throw new Error('rate limited');}
    if(!response.ok)throw new Error('provider unavailable');const text=await response.text();if(text.length>100000)throw new Error('response too large');
    const result=normalizeLandCover(JSON.parse(text),points,now);cache.delete(key);cache.set(key,result);while(cache.size>128)cache.delete(cache.keys().next().value);return result;
   })().finally(()=>pending.delete(key)));
  }
  return reply({...await pending.get(key),cacheHit:false});
 }catch{return reply({error:now<cooldownUntil?'Land-cover provider is rate-limited; retry later.':'Land-cover context is unavailable. No replacement fuel classes were generated.'},now<cooldownUntil?429:502,now<cooldownUntil?{'Retry-After':String(Math.ceil((cooldownUntil-now)/1000))}:{});}
}
