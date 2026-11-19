"""Convert bounded raw research samples to Wildfire Sim observation JSON.

Examples:
 python scripts/convert-research.py --source wildfirespreadts --input selected.tif --output observations.json
 python scripts/convert-research.py --source nirops --input NIROPS.zip --output observations.json --limit 1000
 python scripts/convert-research.py --source uci-cecs --input export.geojson --output observations.json

This prepares source context, not training or calibrated movement labels.
"""
import argparse,csv,io,json,math,sys,zipfile,xml.etree.ElementTree as ET
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'.sites-runtime'/'python'))

def convert_tiff(path):
 import numpy as np,tifffile
 with tifffile.TiffFile(path) as f:
  p=f.pages[0];array=f.asarray();metadata=p.tags.get(42112)
  if metadata is None:raise ValueError('TIFF needs GDAL band descriptions; cannot guess weather channel indices.')
  names={int(item.attrib['sample']):item.text for item in ET.fromstring(metadata.value) if item.attrib.get('role')=='description'}
  if array.ndim!=3:raise ValueError('Expected multi-band TIFF')
  if array.shape[-1]!=len(names):array=np.moveaxis(array,0,-1)
  def values(name):
   indices=[i for i,n in names.items() if n==name]
   if not indices:return None
   v=array[...,indices[0]];return v[np.isfinite(v)]
  def median(name):
   a=values(name);return float(np.median(a)) if a is not None and a.size else None
  direction=values('wind direction');speed=median('wind speed');temperature=median('maximum temperature');active=values('active fire')
  degree=float(np.rad2deg(np.arctan2(np.sin(np.deg2rad(direction)).mean(),np.cos(np.deg2rad(direction)).mean()))%360) if direction is not None and direction.size else None
  return {'id':path.stem,'windKph':round(speed*3.6,3) if speed is not None else None,'windDegree':degree,'humidity':None,'tempC':round(temperature-273.15,3) if temperature is not None else None,'features':{name:median(name) for name in names.values()},'activeFirePixels':int((active>0).sum()) if active is not None else None,'observedChange':f'One daily GeoTIFF observed; {int((active>0).sum()) if active is not None else "unknown"} active-fire pixels. No paired subsequent frame imported; no movement target inferred.','bandNames':names,'rasterShape':list(array.shape),'split':'observation'}

def main():
 parser=argparse.ArgumentParser();parser.add_argument('--source',required=True,choices=['wildfirespreadts','nirops','nasa-firms','google-next-day','uci-cecs']);parser.add_argument('--input',required=True);parser.add_argument('--output',required=True);parser.add_argument('--limit',type=int,default=1000);args=parser.parse_args();path=Path(args.input)
 if not 1<=args.limit<=50000:parser.error('--limit must be 1–50000')
 if path.suffix.lower() in ('.tif','.tiff'):rows=[convert_tiff(path)]
 elif path.suffix.lower() in ('.shp','.dbf','.zip'):
  import shapefile
  if path.suffix.lower()=='.zip':
   with zipfile.ZipFile(path) as archive:
    files=[e for e in archive.infolist() if e.filename.lower().endswith('.dbf')]
    if len(files)!=1:raise ValueError('ZIP must contain exactly one DBF; choose one incident/source export.')
    if files[0].file_size>200000000:raise ValueError('DBF exceeds bounded importer size')
    reader=shapefile.Reader(dbf=io.BytesIO(archive.read(files[0])))
  else:reader=shapefile.Reader(str(path))
  rows=[]
  for i,r in enumerate(reader.iterRecords()):
   if i>=args.limit:break
   d=r.as_dict();acres=d.get('Acres');area=float(acres)*.40468564224 if acres is not None else None
   rows.append({'id':str(d.get('Incident_C') or d.get('Inc_Name') or path.stem)+f':{i}','timestamp':str(d.get('UTC') or d.get('DateUTC') or ''),'areaHa':area,'observedChange':f'Observed perimeter area {area} ha. Attribute-only import; geometry and local weather not loaded.','sourceProperties':{k:str(v) if not isinstance(v,(str,int,float,bool,type(None))) else v for k,v in d.items()}})
 elif path.suffix.lower()=='.csv':
  with path.open(encoding='utf-8-sig',newline='') as f:rows=list(csv.DictReader(f))[:args.limit]
 elif path.suffix.lower() in ('.json','.geojson'):
  value=json.loads(path.read_text(encoding='utf8'));rows=[f.get('properties',{}) for f in value['features']] if value.get('type')=='FeatureCollection' else value.get('records',[]) if isinstance(value,dict) else value
  rows=rows[:args.limit]
 else:raise ValueError('Use a selected TIFF, shapefile/DBF/ZIP, CSV, JSON or GeoJSON. Use import-public-samples.py for TFRecord samples.')
 for i,r in enumerate(rows):r['source']=args.source;r.setdefault('id',path.name+f':{i}')
 Path(args.output).write_text(json.dumps({'records':rows},ensure_ascii=False,allow_nan=False,separators=(',',':')),encoding='utf8');print(json.dumps({'source':args.source,'records':len(rows),'output':str(Path(args.output).resolve())}))
if __name__=='__main__':main()
