export const FOREST_PRESET=Object.freeze({lat:39.03,lon:-120.83,name:'Forest near Foresthill, California',spanKm:2});
export function blendMaterialResponse(rawRatio,contributionPercent=25){
 if(!Number.isFinite(rawRatio)||rawRatio<0||!Number.isFinite(contributionPercent)||contributionPercent<0||contributionPercent>100)throw new Error('Invalid CNN response or contribution.');
 const cappedResponse=Math.min(2,rawRatio),weight=contributionPercent/100;
 return {rawRatio,cappedResponse,contributionPercent,factor:1-weight+weight*cappedResponse};
}
export function interiorMean(values,width,height,border=4){
 if(!(values instanceof Float32Array)||values.length!==width*height||width<=2*border||height<=2*border)throw new Error('Invalid model output dimensions.');
 let sum=0,count=0;
 for(let y=border;y<height-border;y++)for(let x=border;x<width-border;x++){const value=values[y*width+x];if(!Number.isFinite(value)||value<0||value>.080001)throw new Error('Invalid CNN growth output.');sum+=value;count++;}
 return sum/count;
}
export function validateForestCard(card){
 if(card?.id!=='forest-material-cnn-pilot-v1'||card.width!==160||card.height!==128||card.training?.adjacentPairs!==7||card.urbanSupported!==false||!/^[a-f0-9]{64}$/.test(card.onnxSha256||''))throw new Error('Invalid forest model metadata.');
 return card;
}
