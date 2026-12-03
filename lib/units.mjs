// The model works in km/h and °C (what the weather APIs return); the interface
// shows US units. Convert only at display / input time.
export const KPH_PER_MPH=1.609344;
export const kphToMph=kph=>kph/KPH_PER_MPH;
export const mphToKph=mph=>mph*KPH_PER_MPH;
export const cToF=c=>c*9/5+32;
export const fToC=f=>(f-32)*5/9;
