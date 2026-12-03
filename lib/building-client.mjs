export async function fetchBuildingsWithRetry(view,signal){
 for(let attempt=0;attempt<2;attempt++){
  signal.throwIfAborted();
  const response=await fetch('/api/buildings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({lat:view.lat,lon:view.lon,spanKm:view.spanKm,aspect:view.worldHeight/view.worldWidth}),signal});
  if(response.status!==429||attempt===1)return response;
  const seconds=Math.min(60,Math.max(1,Number(response.headers.get('Retry-After'))||15));
  await new Promise((resolve,reject)=>{
   const canceled=()=>{clearTimeout(timer);signal.removeEventListener('abort',canceled);reject(new DOMException('Aborted','AbortError'));};
   const timer=setTimeout(()=>{signal.removeEventListener('abort',canceled);resolve();},seconds*1000);
   signal.addEventListener('abort',canceled,{once:true});if(signal.aborted)canceled();
  });
 }
}
