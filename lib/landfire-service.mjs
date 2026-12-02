// POST /api/landfire — nine sample coordinates -> LANDFIRE 2025 fuel model and canopy values.
// Fixed provider, bounded request/response sizes, request coalescing, 24 h cache,
// 20 uncached requests/minute, and provider 429 cooldown (same policy as /api/land-cover).
import {isCoordinate} from './open-meteo-data.mjs';
import {LANDFIRE_LAYERS,LANDFIRE_SOURCE,normalizeLandfire} from './landfire-fuels.mjs';

const cache=new Map(),pending=new Map();let cooldownUntil=0,budgetStart=0,budget=0;
export function landfireSampleUrl(layer,points){
 const geometry=JSON.stringify({points:points.map(p=>[p.lon,p.lat]),spatialReference:{wkid:4326}});
 const q=new URLSearchParams({geometry,geometryType:'esriGeometryMultipoint',returnFirstValueOnly:'true',interpolation:'RSP_NearestNeighbor',f:'json'});
 return `${LANDFIRE_SOURCE.service}/${LANDFIRE_LAYERS[layer].service}/ImageServer/getSamples?${q}`;
}
export async function landfireEndpoint(request,fetcher=fetch,now=Date.now()){
 const reply=(value,status=200,headers={})=>Response.json(value,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}});
 if(request.method!=='POST')return reply({error:'LANDFIRE fuels require POST.'},405);
 const origin=request.headers.get('origin');if(origin&&origin!==new URL(request.url).origin)return reply({error:'Cross-origin request rejected.'},403);
 let points;try{const text=await request.text();if(text.length>5000)throw new Error();points=JSON.parse(text).coordinates;if(!Array.isArray(points)||points.length!==9||!points.every(isCoordinate))throw new Error();points=points.map(p=>({lat:p.lat,lon:p.lon}));}catch{return reply({error:'Supply nine valid sample coordinates.'},400);}
 const key=JSON.stringify(points),cached=cache.get(key);
 if(cached&&cached.expiresAt>now)return reply({...cached,cacheHit:true});
 if(now<cooldownUntil)return reply({error:'LANDFIRE service is rate-limited; retry later.'},429,{'Retry-After':String(Math.ceil((cooldownUntil-now)/1000))});
 if(now-budgetStart>60000){budgetStart=now;budget=0;}
 try{
  if(!pending.has(key)){
   if(budget>=20)return reply({error:'Too many LANDFIRE requests. Retry in one minute.'},429,{'Retry-After':'60'});budget++;
   pending.set(key,(async()=>{
    const raw={};
    await Promise.all(Object.keys(LANDFIRE_LAYERS).map(async layer=>{
     const response=await fetcher(landfireSampleUrl(layer,points),{signal:AbortSignal.timeout(20000),headers:{Accept:'application/json'}});
     if(response.status===429){const s=Number(response.headers.get('retry-after'));cooldownUntil=now+Math.max(60000,Math.min(3600000,Number.isFinite(s)?s*1000:60000));throw new Error('rate');}
     if(!response.ok)throw new Error('provider');
     const text=await response.text();if(text.length>50000)throw new Error('size');
     raw[layer]=JSON.parse(text);if(raw[layer].error)throw new Error('provider');
    }));
    const value=normalizeLandfire(raw,points,now);
    cache.delete(key);cache.set(key,value);while(cache.size>128)cache.delete(cache.keys().next().value);
    return value;
   })().finally(()=>pending.delete(key)));
  }
  return reply(await pending.get(key));
 }catch{return reply({error:now<cooldownUntil?'LANDFIRE service is rate-limited; retry later.':'LANDFIRE fuels are unavailable. No substitute fuel values were generated.'},now<cooldownUntil?429:502);}
}
