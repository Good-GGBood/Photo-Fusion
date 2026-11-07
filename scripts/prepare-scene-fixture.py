"""Fetch three pinned, reusable photos for real native scene regression tests."""
from pathlib import Path
import hashlib,json,requests
from PIL import Image
R=Path(__file__).resolve().parents[1];W=R/'work/integration-phase30/test-images';W.mkdir(parents=True,exist_ok=True)
commit='e8a42ba85aaf5fd9322ef9ca51bc21063b22fcae'
samples=[('chelsea','Stefan van der Walt, CC0','596aa1e7cb875eb79f437e310381d26b338a81c2da23439704a73c4651e8c4bb'),('coffee','Rachel Michetti, CC0','cc02f8ca188b167c775a7101b5d767d1e71792cf762c33d6fa15a4599b5a8de7'),('astronaut','NASA, public domain','88431cd9653ccd539741b555fb0a46b61558b301d4110412b5bc28b5e3ea6cb5')]
s=requests.Session();s.trust_env=False;rows=[]
for name,credit,expected in samples:
 url=f'https://raw.githubusercontent.com/scikit-image/scikit-image/{commit}/skimage/data/{name}.png';path=W/(name+'.png')
 if not path.is_file():
  response=s.get(url,timeout=30);response.raise_for_status();data=response.content;assert hashlib.sha256(data).hexdigest()==expected,name
  temporary=path.with_suffix('.downloading');temporary.write_bytes(data);temporary.replace(path)
 data=path.read_bytes();assert hashlib.sha256(data).hexdigest()==expected,name
 with Image.open(path) as image:image.verify()
 rows.append(dict(name=name,file=path.name,source=url,credit=credit,sha256=expected,bytes=len(data)))
(W/'sources.json').write_text(json.dumps(dict(repository='scikit-image/scikit-image',version='v0.25.2',commit=commit,licenseEvidence='https://scikit-image.org/docs/stable/api/skimage.data.html',samples=rows),indent=2),encoding='utf-8')
print('PASS three pinned sample photos, actual image bytes and published reuse terms recorded')
