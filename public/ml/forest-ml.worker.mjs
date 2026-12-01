import * as ort from '/onnx/ort.wasm.bundle.min.mjs';
import {blendMaterialResponse,interiorMean,validateForestCard} from './forest-ml.mjs';

self.onmessage=async()=>{
 try{
  self.postMessage({type:'progress',message:'Loading the trained CNN and local inference runtime…'});
  const base=new URL('/models/forest-cnn/',self.location.origin);
  const [cardResponse,modelResponse]=await Promise.all([fetch(new URL('model-card.json',base)),fetch(new URL('material-spread.onnx',base))]);
  if(!cardResponse.ok||!modelResponse.ok)throw new Error('The packaged forest model is unavailable.');
  const card=validateForestCard(await cardResponse.json()),bytes=await modelResponse.arrayBuffer();
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
  if(digest!==card.onnxSha256)throw new Error('The model file does not match its recorded checkpoint export.');
  ort.env.wasm.numThreads=1;
  ort.env.wasm.proxy=false;
  ort.env.wasm.wasmPaths=new URL('/onnx/',self.location.origin).href;
  const session=await ort.InferenceSession.create(bytes,{executionProviders:['wasm'],graphOptimizationLevel:'all'});
  self.postMessage({type:'progress',message:'Running actual CNN inference for forest and unknown material inputs…'});
  const size=card.width*card.height,rates={};
  for(const [name,channel] of [['forest',2],['unknown',5]]){
   const materials=new Float32Array(size*6);materials.fill(1,channel*size,(channel+1)*size);
   const outputs=await session.run({hot:new ort.Tensor('float32',new Float32Array(size),[1,1,card.height,card.width]),materials:new ort.Tensor('float32',materials,[1,6,card.height,card.width]),dt_seconds:new ort.Tensor('float32',Float32Array.of(2),[1])});
   if(!outputs.growth_rate)throw new Error('The CNN did not return material growth responses.');
   rates[name]=interiorMean(outputs.growth_rate.data,card.width,card.height);
  }
  if(rates.unknown<1e-10)throw new Error('The CNN reference response is too small for a stable comparison.');
  const result={...blendMaterialResponse(rates.forest/rates.unknown,25),rates,card,modelSha256:digest};
  await session.release();
  self.postMessage({type:'ready',result});
 }catch(error){self.postMessage({type:'error',message:error?.message||'Forest model inference failed.'});}
};
