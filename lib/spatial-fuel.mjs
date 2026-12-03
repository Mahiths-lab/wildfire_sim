import weights from './neural-fuel-weights.json' with {type:'json'};
import {GRID,sampleWeather} from './fire-model.mjs';
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
export const FUEL_MODEL_INFO={id:weights.id,supervision:weights.supervision,wildfireAccuracy:null};

export function landFuelType(code){
 if([11,12,0].includes(code))return 'none';
 if(code>=21&&code<=24)return 'developed';
 if(code===31)return 'barren';if([41,42,43].includes(code))return 'tree';
 if(code===52)return 'shrub';if([71,81].includes(code))return 'grass';
 if(code===82)return 'crop';if([90,95].includes(code))return 'wetland';return 'none';
}
export function neuralFuelProfile(type,weather){
 const id=weights.types.indexOf(type);if(id<0)throw new Error('Unknown neural fuel class.');
 if(![weather.tempC,weather.humidity,weather.windKph].every(Number.isFinite))throw new Error('Missing weather for fuel inference.');
 let x=weights.types.map((_,i)=>i===id?1:0);
 x.push(clamp(weather.tempC,-10,50)/50,clamp(weather.humidity,0,100)/100,clamp(weather.windKph,0,80)/100,clamp(weather.precipMm||0,0,20)/20);
 weights.layers.forEach((layer,li)=>{x=layer.bias.map((b,j)=>{let v=b;for(let k=0;k<x.length;k++)v+=layer.weight[j][k]*x[k];return li<weights.layers.length-1?Math.max(0,v):clamp(v,0,1);});});
 return {density:type==='none'?0:x[0],equilibrium:x[1]*50,tauHours:Math.max(.2,x[2]*20),residence:Math.max(1,x[3]*90),spread:type==='none'?0:x[4]*2};
}
export function makeSpatialFuel(cover,buildings=null,weather=null){
 if(!cover?.classes||cover.classes.length!==GRID*GRID)return null;
 const field={classes:cover.classes,burnable:cover.burnable,roads:cover.roads||null,water:cover.waterFractions||null,buildings,cache:new Map(),weather,modelId:weights.id};
 field.getCell=(...args)=>fuelCellAt(field,...args);return field;
}
function profileAt(fuel,type,weather,minute){
 if(fuel.weather!==weather){fuel.cache.clear();fuel.weather=weather;}
 // Weather is sampled in five-minute buckets; each homogeneous class shares
 // inference, keeping per-cell rendering and travel-time solving inexpensive.
 const key=`${type}:${Math.floor(minute/5)}`;
 if(!fuel.cache.has(key))fuel.cache.set(key,neuralFuelProfile(type,sampleWeather(weather,Math.floor(minute/5)*5)));
 return fuel.cache.get(key);
}
export function fuelCellAt(fuel,index,weather,minute,densityScale,initialMoisture,arrival=Infinity){
 const type=landFuelType(fuel.classes[index]),base=profileAt(fuel,type,weather,minute),initialBase=profileAt(fuel,type,weather,0);
 const fraction=clamp(fuel.buildings?.fractions[index]||0,0,1),material=fuel.buildings?.materials[index]||0;
 const structureType=material===1?'structure_wood':material===2?'structure_masonry':'structure_unknown';
 const structure=fraction?profileAt(fuel,structureType,weather,minute):base,initialStructure=fraction?profileAt(fuel,structureType,weather,0):initialBase;
 const mix=key=>base[key]*(1-fraction)+structure[key]*fraction;
 // Road pavement and open water in the cell are non-fuel: they remove fuel and
 // slow spread in proportion (cells that are mostly water are barriers instead).
 const paved=clamp((fuel.roads?.[index]||0)+(fuel.water?.[index]||0),0,.95);
 const initialDensity=fuel.burnable[index]?clamp((initialBase.density*(1-fraction)+initialStructure.density*fraction)*(1-paved)*densityScale/65,0,1):0;
 const elapsed=Math.max(0,minute),age=Math.max(0,minute-arrival),residence=initialBase.residence*(1-fraction)+initialStructure.residence*fraction;
 // Explicit conservation / heating integration around neural class parameters.
 // Fuel cannot regenerate during a burn; dead-fuel moisture is not live moisture.
 const consumed=Number.isFinite(arrival)&&minute>=arrival?1-Math.exp(-age/residence):0;
 const ambient=mix('equilibrium')+(initialMoisture-mix('equilibrium'))*Math.exp(-elapsed/(60*mix('tauHours')));
 const moisture=clamp(ambient*Math.exp(-age/Math.max(1,residence*.25)),0,100);
 return {type,structureFraction:fraction,density:initialDensity*(1-consumed),initialDensity,moisture,residence,spread:mix('spread')*(1-paved),paved};
}
export function spatialFuelState(fuel,arrivals,weather,minute,density,moisture){
 if(!fuel)return null;
 const remaining=new Float32Array(GRID*GRID),wetness=new Float32Array(GRID*GRID),residence=new Float32Array(GRID*GRID);
 let active=0,frontDensity=0,frontMoisture=0,consumed=0,structureCells=0;
 for(let i=0;i<remaining.length;i++){
  const p=fuelCellAt(fuel,i,weather,minute,density,moisture,arrivals[i]);
  remaining[i]=p.density*100;wetness[i]=p.moisture;residence[i]=p.residence;
  if(!fuel.burnable[i])continue;
  const age=minute-arrivals[i];consumed+=p.initialDensity-p.density;
  if(age>=0&&age<p.residence*3){active++;frontDensity+=remaining[i];frontMoisture+=p.moisture;}
  if(p.structureFraction>0)structureCells++;
 }
 return {remaining,moisture:wetness,residence,burnable:fuel.burnable,activeCells:active,frontDensity:active?frontDensity/active:null,frontMoisture:active?frontMoisture/active:null,
  consumedFuelIndex:consumed,structureCells,minute};
}
