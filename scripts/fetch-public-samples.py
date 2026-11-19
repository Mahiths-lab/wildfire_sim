import io,json,re,urllib.request,zipfile
from pathlib import Path
OUT=Path(__file__).resolve().parents[1]/'data'/'downloads'
OUT.mkdir(parents=True,exist_ok=True)
urls={
 'nirops':'https://data.mendeley.com/datasets/95rj5d379g/2',
 'nirops-api':'https://data.mendeley.com/public-api/datasets/95rj5d379g/versions/2/files',
 'cecs':'https://cecs.ess.uci.edu/fire-progression/',
 'firms':'https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-20-viirs-c2/csv/J1_VIIRS_C2_USA_contiguous_and_Hawaii_24h.csv',
 'google':'https://www.kaggle.com/api/v1/datasets/download/fantineh/next-day-wildfire-spread/next_day_wildfire_spread_train_00.tfrecord'
}
for name,url in urls.items():
 try:
  req=urllib.request.Request(url,headers={'Range':'bytes=0-2097151','User-Agent':'WildfireSim/1.0 (dataset research)'})
  with urllib.request.urlopen(req,timeout=20) as r:
   data=r.read(2097152);print(name,r.status,r.headers.get('Content-Type'),r.headers.get('Content-Range'),len(data),data[:60])
  (OUT/(name+'.sample')).write_bytes(data)
  if name in ('nirops','nirops-api'):print(name,data.decode(errors='ignore')[-7000:])
  if name=='cecs':print(re.findall(r'<script[^>]+src=["\']([^"\']+)',data.decode(errors='ignore')))
 except Exception as e: print(name,type(e).__name__,str(e))
