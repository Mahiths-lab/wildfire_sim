"""Import bounded REAL samples. No full research archive download or model training.

Run with Python 3.12+. Windows CPython uses the OS certificate store.
Google samples are the first complete training TFRecords from a partial ZIP stream;
the selected shard, split, acquisition time and per-record checksum are retained.
"""
import csv,io,json,math,struct,zlib,urllib.request,datetime,statistics
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
RAW=ROOT/'data'/'downloads'
OUTPUT=ROOT/'public'/'data'/'research-samples.json'
records=[]

def varint(data,at):
 value=0;shift=0
 while at<len(data):
  b=data[at];at+=1;value|=(b&127)<<shift
  if not b&128:return value,at
  shift+=7
  if shift>64:raise ValueError('invalid protobuf integer')
 raise ValueError('truncated protobuf')

def fields(data):
 at=0
 while at<len(data):
  tag,at=varint(data,at);wire=tag&7;number=tag>>3
  if wire==2:
   length,at=varint(data,at);value=data[at:at+length];at+=length
  elif wire==0:value,at=varint(data,at)
  elif wire in (1,5):length=8 if wire==1 else 4;value=data[at:at+length];at+=length
  else:raise ValueError('unexpected protobuf wire type')
  yield number,wire,value

def tf_example(data):
 out={}
 for num,wire,features in fields(data):
  if num!=1:continue
  for _,_,entry in fields(features):
   mapping={n:v for n,w,v in fields(entry)};key=mapping[1].decode();feature=mapping[2]
   for kind,_,values in fields(feature):
    if kind!=2:continue
    packed=b''.join(v for n,w,v in fields(values) if n==1 and w==2)
    out[key]=list(struct.unpack('<'+'f'*(len(packed)//4),packed))
 return out

def masked_crc(data):
 crc=0xffffffff
 for b in data:
  crc^=b
  for _ in range(8):crc=(crc>>1)^((0x82f63b78) if crc&1 else 0)
 crc^=0xffffffff
 return (((crc>>15)|(crc<<17))+0xa282ead8)&0xffffffff

google=RAW/'google.sample'
if google.exists():
 zipbytes=google.read_bytes();name_len,extra_len=struct.unpack_from('<HH',zipbytes,26)
 name=zipbytes[30:30+name_len].decode();start=30+name_len+extra_len
 raw=zlib.decompressobj(-15).decompress(zipbytes[start:]);at=0;count=0
 while at+16<len(raw) and count<16:
  length=struct.unpack_from('<Q',raw,at)[0]
  if at+16+length>len(raw):break
  content=raw[at+12:at+12+length]
  if masked_crc(raw[at:at+8])!=struct.unpack_from('<I',raw,at+8)[0] or masked_crc(content)!=struct.unpack_from('<I',raw,at+12+length)[0]:raise ValueError('TFRecord CRC32C mismatch')
  feature=tf_example(content)
  def med(key):
   a=[x for x in feature.get(key,[]) if math.isfinite(x) and x>-999]
   return statistics.median(a) if a else None
  speed=med('vs');direction=med('th')
  before=sum(v>0 for v in feature.get('PrevFireMask',[]));after=sum(v>0 for v in feature.get('FireMask',[]))
  records.append({'source':'google-next-day','id':f'{name}:record-{count}','split':'train','windKph':round(speed*3.6,3) if speed is not None else None,'windDegree':direction,'humidity':None,'tempC':round(med('tmmx')-273.15,2) if med('tmmx') is not None else None,'observedChange':f'64×64 km training patch; active mask pixels {before} before, {after} next day. Counts are active pixels, not area or individual fires.','currentFirePixels':before,'nextDayFirePixels':after,'features':{key:med(key) for key in ['elevation','th','vs','tmmn','tmmx','sph','pr','pdsi','NDVI','population','erc']},'checksum':'TFRecord CRC32C verified'})
  if count==0:print('Google feature keys:',list(feature),'wind medians',speed,direction)
  at+=16+length;count+=1

firms=RAW/'firms.sample'
if firms.exists():
 rows=list(csv.DictReader(io.StringIO(firms.read_text())))
 for i,r in enumerate(rows):
  lat,lon=float(r['latitude']),float(r['longitude'])
  # California neighborhood around Davis; preserve an honest spatial boundary.
  if not (36<=lat<=41 and -124<=lon<=-119):continue
  records.append({'source':'nasa-firms','id':f"NOAA20:{r['acq_date']}:{r['acq_time']}:{lat}:{lon}",'lat':lat,'lon':lon,'timestamp':f"{r['acq_date']}T{r['acq_time'].zfill(4)[:2]}:{r['acq_time'].zfill(4)[2:]}:00Z",'confidence':r.get('confidence'),'frpMW':float(r['frp']) if r.get('frp') else None,'observedChange':'Near-real-time thermal hotspot detection; not a fire perimeter or a confirmed wildfire.','split':'observation'})
 print('FIRMS total rows:',len(rows),'regional records:',sum(r['source']=='nasa-firms' for r in records))

payload={'acquiredAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'records':records,'notes':'Bounded real samples, not full archives. No model training performed. Google training shard samples use median weather over the patch. NASA records are NOAA-20 VIIRS 24h detections within 36–41 N, 124–119 W. Observation times, not download time, govern freshness.'}
OUTPUT.write_text(json.dumps(payload,ensure_ascii=False,separators=(',',':')),encoding='utf8')
print(json.dumps({'records':len(records),'bySource':{s:sum(r['source']==s for r in records) for s in set(r['source'] for r in records)}}))
