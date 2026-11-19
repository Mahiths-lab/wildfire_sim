"""Bounded range extraction from the official 48 GB ZIP. Never fetch the full ZIP."""
import io,json,urllib.request,zipfile,struct
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'data'/'downloads';OUT.mkdir(parents=True,exist_ok=True)
URL='https://zenodo.org/api/records/8006177/files/WildfireSpreadTS.zip/content'
class RemoteFile(io.RawIOBase):
 def __init__(self,url):
  self.url=url;self.at=0;self.downloaded=0
  with self.request(0,0) as r:
   if r.status!=206:raise ValueError('Server does not support bounded range reads')
   self.size=int(r.headers['Content-Range'].split('/')[-1]);r.read()
 def request(self,a,b):return urllib.request.urlopen(urllib.request.Request(self.url,headers={'Range':f'bytes={a}-{b}','User-Agent':'WildfireSim-dataset-sample/1.0'}),timeout=40)
 def seek(self,offset,whence=0):self.at=offset if whence==0 else self.at+offset if whence==1 else self.size+offset;return self.at
 def tell(self):return self.at
 def seekable(self):return True
 def readable(self):return True
 def read(self,n=-1):
  if n<0:n=self.size-self.at
  n=min(n,self.size-self.at)
  if not n:return b''
  if n>20000000 or self.downloaded+n>30000000:raise ValueError('Bounded sample download limit reached')
  with self.request(self.at,self.at+n-1) as r:
   if r.status!=206:raise ValueError('Range request was ignored')
   data=r.read(n)
  self.at+=len(data);self.downloaded+=len(data);return data

remote=RemoteFile(URL)
with zipfile.ZipFile(remote) as archive:
 files=[e for e in archive.infolist() if e.filename.lower().endswith(('.tif','.tiff'))]
 print('Total TIFF files',len(files),'examples',[(e.filename,e.file_size,e.compress_size) for e in files[:4]],flush=True)
 selected=sorted(files,key=lambda e:e.compress_size)[0]
 if selected.compress_size>15000000:raise ValueError('Smallest sample exceeds sample limit')
 content=archive.read(selected)
 path=OUT/'wildfirespreadts-sample.tif';path.write_bytes(content)
 (OUT/'wildfirespreadts-provenance.json').write_text(json.dumps({'source':URL,'member':selected.filename,'crc':selected.CRC,'bytes':len(content),'rangeBytesDownloaded':remote.downloaded}),encoding='utf8')
 print('Extracted',selected.filename,len(content),'bytes; network bytes',remote.downloaded,flush=True)

# TIFF directory metadata requires no image decoder. Pixel decoding is handled
# by the optional scientific converter, preserving provider band descriptions.
little=content[:2]==b'II';prefix='<' if little else '>';version=struct.unpack_from(prefix+'H',content,2)[0]
print('TIFF header version',version,flush=True)
