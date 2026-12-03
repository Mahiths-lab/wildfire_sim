/** Public Overpass servers, tried in order. The main server often refuses automated requests, so the others are fallbacks. */
export const OVERPASS_ENDPOINTS=[
 'https://overpass-api.de/api/interpreter',
 'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
 'https://overpass.private.coffee/api/interpreter',
 'https://overpass.kumi.systems/api/interpreter'
];
const cooldowns=new Map();
/** Runs a fixed Overpass query, moving to the next server when one refuses, times out, or returns something that is not JSON.
 * A server that refuses or errors is skipped for two minutes for that kind of query only. A timeout never causes a skip,
 * because a slow server may still answer a query with a longer time limit. */
export async function overpassQuery(query,{fetcher=fetch,timeoutMs=30000,read,now=Date.now,kind='default'}={}){
 if(!cooldowns.has(kind))cooldowns.set(kind,new Map());const cooldown=cooldowns.get(kind);
 let lastError=new Error('No Overpass server available.');
 for(const url of OVERPASS_ENDPOINTS){
  if((cooldown.get(url)||0)>now())continue;
  try{
   const response=await fetcher(url,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded','Accept':'application/json','User-Agent':'WildfireSim/0.1 (https://github.com/Mahiths-lab/wildfire_sim)'},body:new URLSearchParams({data:query}).toString(),signal:AbortSignal.timeout(timeoutMs)});
   const data=await read(response);
   if(!data||!Array.isArray(data.elements))throw new Error('Overpass returned no elements.');
   if(data.remark&&/runtime error|timed out|out of memory/i.test(data.remark))throw new Error(data.remark);
   return data;
  }catch(error){lastError=error;if(error?.name!=='TimeoutError'&&error?.name!=='AbortError')cooldown.set(url,now()+120000);}
 }
 throw lastError;
}
export function resetOverpassCooldown(){cooldowns.clear();}
