import {makeTerrainView,locationAt} from './terrain-geo.mjs';
import {normalizeBuildings,normalizeMicrosoftBuildings} from './buildings.mjs';
const cache=new Map(),pending=new Map();let lastRequest=0,overpassUnavailableUntil=0;
async function readBoundedJson(response){
 if(!response.ok)throw new Error('Building provider returned '+response.status);
 const reader=response.body.getReader(),chunks=[];let bytes=0;
 try{while(true){const r=await reader.read();if(r.done)break;bytes+=r.value.byteLength;if(bytes>12000000)throw new Error('Building response exceeds bounded size.');chunks.push(r.value);}}finally{await reader.cancel().catch(()=>{});}
 const all=new Uint8Array(bytes);let offset=0;for(const c of chunks){all.set(c,offset);offset+=c.length;}return JSON.parse(new TextDecoder().decode(all));
}
export async function microsoftBuildings(view,fetcher=fetch){
 const sw=locationAt(view,0,1),ne=locationAt(view,1,0),features=[],seen=new Set();
 for(let offset=0;offset<10000;offset+=2000){
  const params=new URLSearchParams({f:'geojson',where:'1=1',geometry:[sw.lon,sw.lat,ne.lon,ne.lat].join(','),geometryType:'esriGeometryEnvelope',inSR:'4326',outSR:'4326',outFields:'OBJECTID',resultRecordCount:'2000',resultOffset:String(offset),orderByFields:'OBJECTID ASC'});
  const response=await fetcher('https://services.arcgis.com/P3ePLMYs2RVChkJx/arcgis/rest/services/MSBFP2/FeatureServer/0/query?'+params,{signal:AbortSignal.timeout(12000)}),data=await readBoundedJson(response);
  if(data.error||!Array.isArray(data.features))throw new Error('Microsoft building query failed.');
  for(const f of data.features){const id=f.properties?.OBJECTID;if(!Number.isSafeInteger(id)||seen.has(id))throw new Error('Incomplete or repeated building page.');seen.add(id);features.push(f);}
  if(data.features.length<2000&&!data.exceededTransferLimit)return normalizeMicrosoftBuildings({features});
 }
 throw new Error('Building query exceeds 10000-footprint limit.');
}
export async function buildingsEndpoint(request,fetcher=fetch){
 if(request.method!=='POST')return Response.json({error:'POST required.'},{status:405});
 let view,key;
 try{if(Number(request.headers.get('content-length'))>1000)throw new Error();const body=await request.text();if(body.length>1000)throw new Error();const input=JSON.parse(body);
  if(![input.lat,input.lon,input.spanKm,input.aspect].every(Number.isFinite)||input.spanKm>12||input.aspect<.1||input.aspect>4)throw new Error();
  view=makeTerrainView(input.lat,input.lon,input.spanKm,1000,1000*input.aspect);if(view.left<0||view.left+view.worldWidth>1)throw new Error();key=view.id;
 }catch{return Response.json({error:'Building queries require a valid area up to 12 km wide.'},{status:400});}
 const entry=cache.get(key);if(entry&&Date.now()-entry.at<86400000)return Response.json(entry.value);
 if(pending.has(key))return pending.get(key).then(value=>Response.json(value)).catch(()=>Response.json({error:'Building provider unavailable.'},{status:502}));
 if(Date.now()-lastRequest<15000)return Response.json({error:'Building provider cooling down; retry shortly.'},{status:429,headers:{'Retry-After':'15'}});
 lastRequest=Date.now();
 const task=(async()=>{
  const sw=locationAt(view,0,1),ne=locationAt(view,1,0);
  const query=`[out:json][timeout:20][maxsize:33554432];way["building"](${sw.lat},${sw.lon},${ne.lat},${ne.lon});out geom 10001;`;
  let value;
  try{
   if(Date.now()<overpassUnavailableUntil)throw new Error('Primary provider cooling down.');
   const response=await fetcher('https://overpass-api.de/api/interpreter',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded','User-Agent':'WildfireSim/0.1 (experimental local simulator)'},body:new URLSearchParams({data:query}).toString(),signal:AbortSignal.timeout(8000)});
   value=normalizeBuildings(await readBoundedJson(response));
  }catch{overpassUnavailableUntil=Date.now()+300000;value=await microsoftBuildings(view,fetcher);}
  cache.set(key,{at:Date.now(),value});while(cache.size>8)cache.delete(cache.keys().next().value);return value;
 })();pending.set(key,task);
 try{return Response.json(await task);}catch{return Response.json({error:'Building footprints unavailable. Structure behavior is disabled; vegetation estimates remain available.'},{status:502});}finally{pending.delete(key);}
}
