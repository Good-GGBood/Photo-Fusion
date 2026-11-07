"""Optional verified Google Maven cache for this Windows Java TLS environment."""
from pathlib import Path
import hashlib,json,urllib.request
cache=Path('D:/PhotoFusion/work/android/google-maven-verified')
cache.mkdir(parents=True,exist_ok=True)
record=cache/'VERIFIED.json';values=json.loads(record.read_text()) if record.exists() else {}
for extension in ('pom','module','aar'):
 name=f'androidx/webkit/webkit/1.14.0/webkit-1.14.0.{extension}'
 url='https://dl.google.com/dl/android/maven2/'+name
 official=urllib.request.urlopen(url+'.sha1',timeout=40).read().decode().strip().split()[0]
 target=cache/name
 if target.exists():data=target.read_bytes()
 else:data=urllib.request.urlopen(url,timeout=60).read()
 assert hashlib.sha1(data).hexdigest()==official,name
 target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(data)
 values[name]=dict(source=url,sha256=hashlib.sha256(data).hexdigest(),officialSha1=official)
 print('Verified official Google Maven:',target.name,len(data),flush=True)
record.write_text(json.dumps(values,indent=2)+'\n')
