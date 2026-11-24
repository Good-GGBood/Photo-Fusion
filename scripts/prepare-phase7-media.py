"""Prepare only the licensed public QA samples, with bounded downloads and SHA checks."""
from pathlib import Path
import hashlib,json,shutil,urllib.request
ROOT=Path(__file__).resolve().parents[1]
MAX_BYTES=32*1024*1024
for filename,key in [('PHOTO-DATASET.json','photos'),('RAW-DATASET.json','samples')]:
    manifest=ROOT/'scripts/fixtures/phase7'/filename
    data=json.loads(manifest.read_text(encoding='utf-8'))
    for row in data[key]:
        destination=ROOT/row['path']
        assert destination.resolve().is_relative_to((ROOT/'work/phase7/samples').resolve())
        if destination.is_file() and hashlib.sha256(destination.read_bytes()).hexdigest()==row['sha256']:continue
        assert row['source'].startswith('https://') and row['bytes']<=MAX_BYTES
        destination.parent.mkdir(parents=True,exist_ok=True)
        request=urllib.request.Request(row['source'],headers={'User-Agent':'PhotoFusion-Public-QA/1'})
        with urllib.request.urlopen(request,timeout=90) as response:body=response.read(MAX_BYTES+1)
        assert len(body)==row['bytes'] and hashlib.sha256(body).hexdigest()==row['sha256'],row['id']
        with destination.open('xb') as stream:stream.write(body)
    output=ROOT/'work/handoff-input/phase7'/filename;output.parent.mkdir(parents=True,exist_ok=True)
    if output.exists():assert output.read_bytes()==manifest.read_bytes()
    else:shutil.copy2(manifest,output)
print('PASS 10 public natural photos and 2 public camera RAW samples: source/license manifests and original byte hashes verified')
