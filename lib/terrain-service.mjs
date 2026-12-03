const cache=new Map(),pending=new Map();
const MAX_CACHE_BYTES=12000000;let cacheBytes=0;
const json=(error,status)=>Response.json({error},{status,headers:{'Cache-Control':'no-store'}});
function responseFor(entry){return new Response(entry.bytes.slice(0),{headers:{'Content-Type':entry.contentType,'Cache-Control':`public, max-age=${entry.ttl}`,'X-Content-Type-Options':'nosniff'}});}
/** A fixed allowlist of public tile providers; arbitrary upstream URLs are rejected. */
export async function terrainTileEndpoint(request,fetcher=fetch){
 if(request.method!=='GET')return json('Terrain tiles require GET.',405);
 const match=new URL(request.url).pathname.match(/^\/api\/terrain\/(dem|map|satellite|labels)\/(\d{1,2})\/(\d+)\/(\d+)$/);
 if(!match)return json('Invalid terrain tile.',400);
 const [,kind,zText,xText,yText]=match,z=Number(zText),x=Number(xText),y=Number(yText);
 if(z<0||z>16||!Number.isSafeInteger(x)||!Number.isSafeInteger(y)||x<0||y<0||x>=2**z||y>=2**z||(kind==='dem'&&z>14))return json('Tile coordinates are outside the supported range.',400);
 const key=`${kind}/${z}/${x}/${y}`,cached=cache.get(key);
 if(cached&&cached.expires>Date.now()){cache.delete(key);cache.set(key,cached);return responseFor(cached);}
 if(cached){cacheBytes-=cached.bytes.byteLength;cache.delete(key);}
 try{
  if(!pending.has(key))pending.set(key,(async()=>{
   const url=kind==='dem'?`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`:kind==='satellite'?`https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`:kind==='labels'?`https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/${z}/${y}/${x}`:`https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/${z}/${y}/${x}`;
   const upstream=await fetcher(url,{signal:AbortSignal.timeout(18000),headers:{Accept:'image/png,image/jpeg','User-Agent':'WildfireSim/0.1'}});
   if(!upstream.ok)throw new Error('provider unavailable');
   const contentType=upstream.headers.get('content-type')?.split(';')[0];
   if(!['image/png','image/jpeg'].includes(contentType)||Number(upstream.headers.get('content-length')||0)>2000000)throw new Error('invalid tile response');
   const bytes=await upstream.arrayBuffer();if(bytes.byteLength>2000000)throw new Error('tile too large');
   const ttl=kind==='dem'?604800:86400,entry={bytes,contentType,ttl,expires:Date.now()+ttl*1000};
   while(cacheBytes+bytes.byteLength>MAX_CACHE_BYTES&&cache.size){const oldest=cache.keys().next().value;cacheBytes-=cache.get(oldest).bytes.byteLength;cache.delete(oldest);}
   cache.set(key,entry);cacheBytes+=bytes.byteLength;return entry;
  })().finally(()=>pending.delete(key)));
  return responseFor(await pending.get(key));
 }catch{return json(kind==='dem'?'Elevation tiles are temporarily unavailable.':'Map imagery is temporarily unavailable.',502);}
}
