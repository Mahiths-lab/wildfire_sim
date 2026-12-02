import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {decodeRuns,decodeBase64Bytes,decodeEvent,pairScores,validateIndex,PILOT_SCHEMA} from '../lib/pilot-data.mjs';

test('run-length masks decode exactly and reject malformed data',()=>{
 assert.deepEqual([...decodeRuns([0,3,1,2,0,1],6)],[0,0,0,1,1,0]);
 for(const bad of [[0,3,1],[0,7],[0,0,1,6],[300,6],[0,2,1,2]])assert.throws(()=>decodeRuns(bad,6));
 assert.deepEqual([...decodeBase64Bytes(Buffer.from([1,2,3]).toString('base64'),3)],[1,2,3]);
 assert.throws(()=>decodeBase64Bytes(Buffer.from([1,2]).toString('base64'),3));
});
test('event decoding and pair scores',()=>{
 const H=8,W=8,n=64,mask=i=>[0,i,1,1,0,n-i-1];
 const raw={schema:PILOT_SCHEMA,shape:[H,W],hillshade:Buffer.alloc(n,200).toString('base64'),water:[0,n],
  frames:[{day:'2021-08-01',nextDay:'2021-08-02',observed:mask(10),burned:mask(10),nextObserved:[0,10,1,2,0,52],nirops:null,forecasts:{cnn:[0,11,1,1,0,52]}}]};
 const ev=decodeEvent(raw);assert.equal(ev.frames[0].forecasts.cnn[11],1);assert.equal(ev.frames[0].nirops,null);
 const s=pairScores(ev.frames[0].forecasts.cnn,ev.frames[0].nextObserved,ev.water);
 assert.deepEqual([s.tp,s.fp,s.fn],[1,0,1]);assert.equal(s.iou,0.5);assert.equal(s.areaBias,-0.5);
 assert.throws(()=>decodeEvent({...raw,schema:'x'}));assert.throws(()=>validateIndex({schema:PILOT_SCHEMA}));
});
test('exported pilot index, if present, is consistent with its event files',()=>{
 const p=new URL('../public/data/pilot/index.json',import.meta.url);
 if(!existsSync(p))return;
 const index=validateIndex(JSON.parse(readFileSync(p,'utf8')));
 assert.ok(index.events.length>=1);
 for(const e of index.events){
  const ev=decodeEvent(JSON.parse(readFileSync(new URL(`../public/data/pilot/${e.file}`,import.meta.url),'utf8')));
  assert.equal(ev.frames.length,e.days);
  for(const f of ev.frames)for(const m of [f.observed,f.burned,f.nextObserved,...Object.values(f.forecasts)])assert.equal(m.length,ev.H*ev.W);
 }
 for(const m of Object.values(index.summary.models))assert.ok(m.test.pairs>0&&m.test.events>0);
});
