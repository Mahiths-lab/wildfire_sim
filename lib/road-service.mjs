import {makeTerrainView,locationAt} from './terrain-geo.mjs';
import {normalizeRoads,ROAD_QUERY_CLASSES} from './roads.mjs';
const cache=new Map(),pending=new Map();let lastRequest=0;
const MAX_SPAN_KM=20;
async function readBoundedJson(response){
 if(!response.ok)throw new Error('Road provider returned '+response.status);
 const text=await response.text();if(text.length>30000000)throw new Error('Road response exceeds bounded size.');return JSON.parse(text);
}
/** Fixed Overpass query for OSM highway ways inside a bounded simulation footprint. */
export async function roadsEndpoint(request,fetcher=fetch){
 if(request.method!=='POST')return Response.json({error:'POST required.'},{status:405});
 let view;
 try{const body=await request.text();if(body.length>1000)throw new Error();const input=JSON.parse(body);
  if(![input.lat,input.lon,input.spanKm,input.aspect].every(Number.isFinite)||input.spanKm>MAX_SPAN_KM||input.aspect<.1||input.aspect>4)throw new Error();
  view=makeTerrainView(input.lat,input.lon,input.spanKm,1000,1000*input.aspect);if(view.left<0||view.left+view.worldWidth>1)throw new Error();
 }catch{return Response.json({error:`Road queries require a valid area up to ${MAX_SPAN_KM} km wide.`},{status:400});}
 const key=view.id,entry=cache.get(key);if(entry&&Date.now()-entry.at<86400000)return Response.json(entry.value);
 if(pending.has(key))return pending.get(key).then(value=>Response.json(value)).catch(()=>Response.json({error:'Road provider unavailable.'},{status:502}));
 if(Date.now()-lastRequest<5000)return Response.json({error:'Road provider cooling down; retry shortly.'},{status:429,headers:{'Retry-After':'5'}});
 lastRequest=Date.now();
 const task=(async()=>{
  const sw=locationAt(view,0,1),ne=locationAt(view,1,0);
  const query=`[out:json][timeout:25][maxsize:67108864];way["highway"~"^(${ROAD_QUERY_CLASSES.join('|')})$"](${sw.lat},${sw.lon},${ne.lat},${ne.lon});out geom;`;
  const response=await fetcher('https://overpass-api.de/api/interpreter',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded','User-Agent':'WildfireSim/0.1 (experimental local simulator)'},body:new URLSearchParams({data:query}).toString(),signal:AbortSignal.timeout(30000)});
  const value=normalizeRoads(await readBoundedJson(response));
  cache.set(key,{at:Date.now(),value});while(cache.size>8)cache.delete(cache.keys().next().value);return value;
 })();pending.set(key,task);
 try{return Response.json(await task);}catch{return Response.json({error:'Road network unavailable. Roads are not treated as fuel breaks for this area.'},{status:502});}finally{pending.delete(key);}
}
export async function fetchRoads(view,signal){
 for(let attempt=0;attempt<3;attempt++){
  signal.throwIfAborted();
  const response=await fetch('/api/roads',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({lat:view.lat,lon:view.lon,spanKm:view.spanKm,aspect:view.worldHeight/view.worldWidth}),signal});
  if(response.status!==429||attempt===2)return response;
  await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,5000);signal.addEventListener('abort',()=>{clearTimeout(timer);reject(new DOMException('Aborted','AbortError'));},{once:true});});
 }
}
