import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {blendMaterialResponse,interiorMean,validateForestCard} from '../lib/forest-ml.mjs';
import {GRID,buildArrivalTimes,makeDemoWeather} from '../lib/fire-model.mjs';

test('zero CNN growth stays zero at full contribution and returns baseline at zero contribution',()=>{
 assert.equal(blendMaterialResponse(0,100).factor,0);
 assert.equal(blendMaterialResponse(0,25).factor,.75);
 assert.equal(blendMaterialResponse(0,0).factor,1);
 assert.equal(blendMaterialResponse(20,100).factor,2);
 for(const args of [[NaN,25],[-1,25],[1,-1],[1,101]])assert.throws(()=>blendMaterialResponse(...args));
});
test('a real neural modifier changes propagation without altering the default baseline',()=>{
 const weather=makeDemoWeather();weather.hours=[];
 const ignition={x:.5,y:.5},terrain={widthMeters:2000,heightMeters:2000};
 const original=buildArrivalTimes(weather,65,12,ignition,null,terrain);
 const baseline=buildArrivalTimes(weather,65,12,ignition,null,terrain,1);
 assert.deepEqual(baseline,original);
 const slower=buildArrivalTimes(weather,65,12,ignition,null,terrain,.75);
 const mid=(GRID-1)/2,neighbor=mid*GRID+mid+1;
 assert.ok(slower[neighbor]>baseline[neighbor]);
 const stopped=buildArrivalTimes(weather,65,12,ignition,null,terrain,0);
 assert.equal(stopped.filter(Number.isFinite).length,1);
 assert.throws(()=>buildArrivalTimes(weather,65,12,ignition,null,terrain,NaN));
});
test('growth-map reduction excludes padded boundaries and rejects invalid outputs',()=>{
 const values=new Float32Array(160*128);values.fill(.02);
 assert.ok(Math.abs(interiorMean(values,160,128)-.02)<1e-8);
 values[0]=1;assert.ok(Math.abs(interiorMean(values,160,128)-.02)<1e-8);
 values[5*160+5]=NaN;assert.throws(()=>interiorMean(values,160,128));
 assert.throws(()=>interiorMean(new Float32Array(1),160,128));
});
test('packaged model matches its provenance and retains the weak-model findings',()=>{
 const folder=new URL('../public/models/forest-cnn/',import.meta.url);
 const card=validateForestCard(JSON.parse(fs.readFileSync(new URL('model-card.json',folder),'utf8')));
 const bytes=fs.readFileSync(new URL('material-spread.onnx',folder));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),card.onnxSha256);
 assert.ok(card.pytorchOnnxMaxError<1e-5);assert.equal(card.accuracy,null);
 assert.equal(card.urbanSupported,false);assert.equal(card.weatherInputs,false);assert.equal(card.geographicScaleCalibrated,false);
 assert.equal(card.verificationProfile[0].active_pixels,29);assert.equal(card.verificationProfile.at(-1).active_pixels,0);
 assert.equal(blendMaterialResponse(card.hybridAssist.rawRatio,25).factor,card.hybridAssist.defaultBlendedFactor);
 assert.equal(fs.readFileSync(new URL('materials.f32',folder)).length,160*128*6*4);
 assert.throws(()=>validateForestCard({...card,urbanSupported:true}));
});
