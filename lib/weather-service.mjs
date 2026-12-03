/** @param {unknown} value */
const finite = (value) => typeof value==='number' && Number.isFinite(value);
function normalizePoint(point) {
  if(!point || !['wind_kph','wind_degree','humidity','temp_c'].every(k=>finite(point[k]))) throw new Error('invalid-weather');
  if(point.wind_kph<0||point.wind_degree<0||point.wind_degree>360||point.humidity<0||point.humidity>100)throw new Error('invalid-weather');
  return {windKph:point.wind_kph,windDegree:point.wind_degree,gustKph:finite(point.gust_kph)?point.gust_kph:point.wind_kph,humidity:point.humidity,tempC:point.temp_c,precipMm:finite(point.precip_mm)?point.precip_mm:0,updatedEpoch:point.last_updated_epoch};
}
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const messages={1002:'A WeatherAPI key is required.',1003:'Enter a city or latitude,longitude.',1006:'That location was not found. Try city, region or latitude,longitude.',2006:'WeatherAPI rejected this key. Check your account key and try again.',2007:'Your WeatherAPI quota has been reached.',2008:'This WeatherAPI key is disabled.',2009:'Your WeatherAPI plan does not allow this request.'};

/** @param {Request} request @param {{WEATHERAPI_KEY?:string}} env @param {typeof fetch} [fetcher] */
export async function weatherEndpoint(request,env={},fetcher=fetch) {
  if(request.method!=='POST')return json({error:'Use POST for weather requests.'},405);
  if(request.headers.get('origin') && request.headers.get('origin')!==new URL(request.url).origin)return json({error:'Cross-origin requests are not allowed.'},403);
  if(Number(request.headers.get('content-length')||0)>4096)return json({error:'Request is too large.'},413);
  let body;
  try {const text=await request.text();if(text.length>4096)return json({error:'Request is too large.'},413);body=JSON.parse(text);} catch{return json({error:'Send a valid JSON request.'},400);}
  const key=(typeof body?.apiKey==='string'?body.apiKey.trim():'')||env.WEATHERAPI_KEY?.trim();
  const query=typeof body?.query==='string'?body.query.trim():'';
  if(!key)return json({error:'Connect a WeatherAPI.com key to load live conditions.',needsKey:true},401);
  if(key.length>160||query.length>160||query.length<2)return json({error:'Enter a location between 2 and 160 characters.'},400);
  async function call(endpoint){
    const url=new URL(`https://api.weatherapi.com/v1/${endpoint}.json`);url.searchParams.set('key',key);url.searchParams.set('q',query);url.searchParams.set('aqi','no');if(endpoint==='forecast')url.searchParams.set('days','3');
    const response=await fetcher(url,{signal:AbortSignal.timeout(12000),headers:{Accept:'application/json'}});
    return {response,payload:await response.json()};
  }
  try {
    let {response,payload}=await call('forecast'),forecastUnavailable=false;
    if(payload.error?.code===2009){({response,payload}=await call('current'));forecastUnavailable=true;}
    if(!response.ok || payload.error)return json({error:messages[payload.error?.code]||'WeatherAPI is temporarily unavailable. Please try again.',providerCode:payload.error?.code},response.status===429?429:400);
    if(!payload.location||!finite(payload.location.lat)||!finite(payload.location.lon))throw new Error('invalid-weather');
    const current=normalizePoint(payload.current),anchorEpoch=payload.location.localtime_epoch||Math.floor(Date.now()/1000);
    const hours=(payload.forecast?.forecastday||[]).flatMap(d=>d.hour||[]).filter(h=>finite(h.time_epoch)&&h.time_epoch>anchorEpoch).sort((a,b)=>a.time_epoch-b.time_epoch).slice(0,48).map(h=>({...normalizePoint(h),epoch:h.time_epoch,label:h.time?.slice(11,16)||''}));
    return json({mode:'live',location:{name:payload.location.name,region:payload.location.region,country:payload.location.country,lat:payload.location.lat,lon:payload.location.lon,tz:payload.location.tz_id},current,hours,anchorEpoch,fetchedAt:Date.now(),forecastUnavailable:forecastUnavailable||hours.length===0});
  }catch(error){return json({error:error?.name==='TimeoutError'?'WeatherAPI took too long to respond. Please try again.':'Could not retrieve valid WeatherAPI data. Check your connection and try again.'},502);}
}
