import {GRID} from './fire-model.mjs';

// Arrival time at each output pixel, interpolated bilinearly between cell centers so the
// fire front is drawn as a smooth curve instead of square cells. Next to unburned cells the
// burned edge is drawn along the half-way contour between burned and unburned cell centers.
// `rect` is where the whole simulation grid lands in output pixels, so only the visible
// part is sampled, at screen resolution. `nearest` receives each pixel's cell index (-1 outside).
export function arrivalField(arrivals,width,height=width,rect={x:0,y:0,width,height},nearest=null){
 const field=new Float32Array(width*height).fill(Infinity),c=[0,0,0,0];
 if(nearest)nearest.fill(-1);
 for(let py=0;py<height;py++){
  const gy=(py+.5-rect.y)/rect.height*GRID;if(gy<0||gy>=GRID)continue;
  const v=Math.max(0,Math.min(GRID-1,gy-.5)),y0=Math.min(GRID-2,Math.floor(v)),fy=v-y0,row=Math.floor(gy)*GRID;
  for(let px=0;px<width;px++){
   const gx=(px+.5-rect.x)/rect.width*GRID;if(gx<0||gx>=GRID)continue;
   const k=py*width+px;if(nearest)nearest[k]=row+Math.floor(gx);
   const u=Math.max(0,Math.min(GRID-1,gx-.5)),x0=Math.min(GRID-2,Math.floor(u)),fx=u-x0,i=y0*GRID+x0;
   c[0]=arrivals[i];c[1]=arrivals[i+1];c[2]=arrivals[i+GRID];c[3]=arrivals[i+GRID+1];
   const w0=(1-fx)*(1-fy),w1=fx*(1-fy),w2=(1-fx)*fy,w3=fx*fy;
   if(Number.isFinite(c[0])&&Number.isFinite(c[1])&&Number.isFinite(c[2])&&Number.isFinite(c[3])){field[k]=c[0]*w0+c[1]*w1+c[2]*w2+c[3]*w3;continue;}
   // Edge of the burned area: the edge follows the 50% contour of the burned/unburned
   // indicator (a smooth curve), and the time is the weighted mean of the burned corners.
   let weight=0,sum=0;
   if(Number.isFinite(c[0])){weight+=w0;sum+=c[0]*w0;}if(Number.isFinite(c[1])){weight+=w1;sum+=c[1]*w1;}
   if(Number.isFinite(c[2])){weight+=w2;sum+=c[2]*w2;}if(Number.isFinite(c[3])){weight+=w3;sum+=c[3]*w3;}
   if(weight>=.5)field[k]=sum/weight;
  }
 }
 return field;
}
