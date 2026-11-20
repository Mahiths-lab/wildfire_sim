const responses=new Map(),pending=new Map();
export async function requestRegionalWeather(coordinates,signal){
 const key=JSON.stringify(coordinates),existing=responses.get(key);
 if(existing&&existing.expiresAt>Date.now())return existing;
 // Share transport across React mounts; each consumer independently honors cancellation.
 if(!pending.has(key)){
  const promise=fetch('/api/open-meteo',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({coordinates}),signal:AbortSignal.timeout(25000)}).then(async response=>{
   const data=await response.json();if(!response.ok)throw new Error(data.error||'Open-Meteo request failed.');
   responses.set(key,data);while(responses.size>8)responses.delete(responses.keys().next().value);return data;
  });pending.set(key,promise);promise.finally(()=>pending.delete(key)).catch(()=>{});
 }
 const data=await pending.get(key);if(signal?.aborted)throw new DOMException('Canceled','AbortError');return data;
}
export async function searchWeatherLocations(query,signal){
 const response=await fetch('/api/open-meteo/search',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query}),signal});
 const body=await response.json();if(!response.ok)throw new Error(body.error||'Location search failed.');return body.results;
}
