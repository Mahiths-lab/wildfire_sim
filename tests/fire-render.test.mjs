import test from 'node:test';
import assert from 'node:assert/strict';
import {GRID} from '../lib/fire-model.mjs';
import {arrivalField} from '../lib/fire-render.mjs';
test('the drawn fire front is interpolated between cells instead of square blocks',()=>{
 const arrivals=new Float32Array(GRID*GRID).fill(Infinity);
 for(let y=0;y<GRID;y++)for(let x=0;x<GRID;x++)arrivals[y*GRID+x]=x*10;
 const res=GRID*2,field=arrivalField(arrivals,res),row=Math.floor(res/2);
 const a=field[row*res+40],b=field[row*res+41];assert.ok(b>a&&b-a<10,'neighbouring pixels differ by a fraction of a cell');
 assert.equal(new Set(Array.from(field.subarray(row*res+20,row*res+60))).size,40);
});
test('a zoomed-in view samples only the visible part of the grid at screen resolution',()=>{
 const arrivals=new Float32Array(GRID*GRID).fill(Infinity);
 for(let y=0;y<GRID;y++)for(let x=0;x<GRID;x++)arrivals[y*GRID+x]=x;
 // The whole grid is 20x wider than the 1000 px screen, centered on it.
 const w=1000,h=500,rect={x:-9500,y:-4750,width:20000,height:10000},nearest=new Int32Array(w*h);
 const t=performance.now(),field=arrivalField(arrivals,w,h,rect,nearest);assert.ok(performance.now()-t<1500);
 const m=(GRID-1)/2;assert.equal(nearest[250*w+500]%GRID,m);
 const values=new Set(Array.from(field.subarray(250*w,251*w)));assert.ok(values.size>500,'one cell spans many pixels with distinct times');
 const off=arrivalField(arrivals,10,10,{x:100,y:100,width:50,height:50},new Int32Array(100));assert.ok(off.every(v=>v===Infinity));
});
test('unburned surroundings stay empty and the burned edge sits half way to unburned cells',()=>{
 const arrivals=new Float32Array(GRID*GRID).fill(Infinity),m=(GRID-1)/2;
 for(let y=0;y<GRID;y++)for(let x=0;x<=m;x++)arrivals[y*GRID+x]=5;
 const res=GRID*4,field=arrivalField(arrivals,res),row=2*res*m;
 assert.equal(field[res-1],Infinity);assert.equal(field[row+4*m],5);
 // Cell m's center is at pixel 4m+2, cell m+1's at 4m+6: the edge falls at the midpoint.
 assert.equal(field[row+4*m+3],5);assert.equal(field[row+4*m+4],Infinity);
});
