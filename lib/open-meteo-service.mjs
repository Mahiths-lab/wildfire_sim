import {OPEN_METEO_MODEL,VARIABLE_NAMES,normalizeWeatherLocation,isCoordinate,weatherIsStale} from './open-meteo-data.mjs';

const TTL=15*60*1000;
class WeatherError extends Error {constructor(message,status=502,retryAfter=null){super(message);this.status=status;this.retryAfter=retryAfter;}}
const json=(body,status=200,extra={})=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...extra}});
const coordinateKey=p=>`${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
export function buildOpenMeteoUrl(coordinates){
 const url=new URL('https://api.open-meteo.com/v1/forecast');
 const params={latitude:coordinates.map(p=>p.lat).join(','),longitude:coordinates.map(p=>p.lon).join(','),models:OPEN_METEO_MODEL.id,
  current:VARIABLE_NAMES.join(','),hourly:VARIABLE_NAMES.join(','),forecast_hours:'76',past_hours:'24',timeformat:'unixtime',timezone:'GMT',wind_speed_unit:'kmh',temperature_unit:'celsius',precipitation_unit:'mm',cell_selection:'nearest'};
 for(const [k,v] of Object.entries(params))url.searchParams.set(k,v);return url;
}
export function createOpenMeteoService({fetcher=fetch,now=Date.now}={}){
 const cache=new Map(),flights=new Map(),searchCache=new Map();let cooldown=0,budgets=[];
 function admit(cost){
  const time=now();if(time<cooldown)throw new WeatherError('Open-Meteo is rate limited. Wait before retrying.',429,Math.ceil((cooldown-time)/1000));
  budgets=budgets.filter(x=>x.at>time-86400000);
  for(const [duration,limit] of [[60000,200],[3600000,2000],[86400000,8000]])if(budgets.filter(x=>x.at>time-duration).reduce((n,x)=>n+x.cost,0)+cost>limit)throw new WeatherError('Local weather request budget reached. Cached data is still available; retry later.',429,60);
  budgets.push({at:time,cost});
 }
 async function fetchJson(url,cost){
  admit(cost);let response;
  try{response=await fetcher(url,{signal:AbortSignal.timeout(20000),headers:{Accept:'application/json'}});}catch{throw new WeatherError('Could not reach Open-Meteo. Check your connection and retry.');}
  if(response.status===429){
   const raw=response.headers.get('Retry-After'),seconds=raw&&Number.isFinite(Number(raw))?Number(raw):raw?(Date.parse(raw)-now())/1000:60;
   const retry=Math.max(1,Math.min(3600,Number.isFinite(seconds)?seconds:60));cooldown=now()+retry*1000;
   throw new WeatherError('Open-Meteo rate limit reached. No substitute readings were generated.',429,Math.ceil(retry));
  }
  if(!response.ok)throw new WeatherError(response.status===400?'Open-Meteo rejected the requested model or variables.':'Open-Meteo is temporarily unavailable.',502);
  let body;try{body=await response.json();}catch{throw new WeatherError('Open-Meteo returned invalid JSON.');}
  if(body?.error)throw new WeatherError('Open-Meteo could not provide this forecast.');return body;
 }
 async function getWeather(coordinates){
  if(!Array.isArray(coordinates)||!coordinates.length||coordinates.length>25||!coordinates.every(isCoordinate))throw new WeatherError('Send 1–25 coordinates between 85°S and 85°N, with valid longitudes.',400);
  const unique=[...new Map(coordinates.map(p=>[coordinateKey(p),{lat:p.lat,lon:p.lon}])).values()];
  const missing=unique.filter(p=>!cache.has(coordinateKey(p))||cache.get(coordinateKey(p)).expiresAt<=now());
  if(missing.length){
   const key=missing.map(coordinateKey).sort().join(';');
   if(!flights.has(key)){
    const flight=(async()=>{
     const raw=await fetchJson(buildOpenMeteoUrl(missing),missing.length*4),list=Array.isArray(raw)?raw:[raw],time=now();
     if(list.length!==missing.length)throw new WeatherError('Open-Meteo returned an incomplete coordinate batch.');
     const entries=list.map((value,i)=>({key:coordinateKey(missing[i]),location:normalizeWeatherLocation(value,missing[i],time),fetchedAt:time,expiresAt:time+TTL}));
     for(const entry of entries){cache.delete(entry.key);cache.set(entry.key,entry);}
     while(cache.size>128)cache.delete(cache.keys().next().value);
    })();flights.set(key,flight);
    flight.finally(()=>flights.delete(key)).catch(()=>{});
   }
   await flights.get(key);
  }
  const entries=coordinates.map(p=>cache.get(coordinateKey(p)));
  const bundle={source:'Open-Meteo',model:OPEN_METEO_MODEL,fetchedAt:Math.min(...entries.map(e=>e.fetchedAt)),expiresAt:Math.min(...entries.map(e=>e.expiresAt)),locations:entries.map((e,i)=>({...e.location,requested:{lat:coordinates[i].lat,lon:coordinates[i].lon}})),cache:{hit:missing.length===0,ttlSeconds:TTL/1000},license:'CC BY 4.0; free endpoint for non-commercial use',uniqueModelCells:new Set(entries.map(e=>`${e.location.modelCell.lat},${e.location.modelCell.lon}`)).size};
  return {...bundle,stale:weatherIsStale(bundle,now())};
 }
 async function geocode(query){
  if(typeof query!=='string'||query.trim().length<2||query.length>120)throw new WeatherError('Search using 2–120 characters.',400);
  const key=query.trim().toLowerCase(),existing=searchCache.get(key);if(existing?.expiresAt>now())return existing.data;
  const url=new URL('https://geocoding-api.open-meteo.com/v1/search');url.searchParams.set('name',query.trim());url.searchParams.set('count','6');url.searchParams.set('language','en');
  const payload=await fetchJson(url,1);
  const results=(payload.results||[]).filter(r=>isCoordinate({lat:r.latitude,lon:r.longitude})).slice(0,6).map(r=>({id:r.id,name:String(r.name).slice(0,100),region:String(r.admin1||'').slice(0,100),country:String(r.country||'').slice(0,100),lat:r.latitude,lon:r.longitude}));
  const data={source:'Open-Meteo Geocoding / GeoNames',results};searchCache.set(key,{data,expiresAt:now()+86400000});while(searchCache.size>64)searchCache.delete(searchCache.keys().next().value);return data;
 }
 return {getWeather,geocode};
}
const service=createOpenMeteoService();
export async function openMeteoEndpoint(request,instance=service){
 if(request.method!=='POST')return json({error:'Use POST for Open-Meteo requests.'},405);
 if(request.headers.get('origin')&&request.headers.get('origin')!==new URL(request.url).origin)return json({error:'Cross-origin requests are not allowed.'},403);
 try{
  const raw=await request.text();if(raw.length>8000)return json({error:'Weather request is too large.'},413);
  let body;try{body=JSON.parse(raw);}catch{return json({error:'Send valid JSON.'},400);}
  if(!body||typeof body!=='object'||Array.isArray(body))return json({error:'Send a JSON object.'},400);
  const result=new URL(request.url).pathname.endsWith('/search')?await instance.geocode(body.query):await instance.getWeather(body.coordinates);
  return json(result);
 }catch(error){return json({error:error instanceof WeatherError?error.message:'Weather response validation failed; no readings were substituted.',retryAfterSeconds:error.retryAfter||null},error.status||502,error.retryAfter?{'Retry-After':String(error.retryAfter)}:{});}
}
