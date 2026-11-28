"""Download the fixed licensed COCO subset into work/, preserving its source hashes."""
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor, as_completed
import argparse, hashlib, json, os, time, urllib.request
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
p = argparse.ArgumentParser(description=__doc__)
p.add_argument('--work', type=Path, required=True)
p.add_argument('--manifest', type=Path, default=ROOT/'scripts/fixtures/bilingual/COCO-1000-EN-ZH.json')
args = p.parse_args()
work = args.work.resolve()
assert work.is_relative_to((ROOT/'work').resolve()), 'Use an isolated directory under repository work/'
destination = work/'coco-images'
destination.mkdir(parents=True, exist_ok=True)
source = args.manifest.resolve()
dataset = json.loads(source.read_text(encoding='utf-8'))
assert len(dataset['images']) == 1000

def prepare(row):
    filename = row['file_name']
    assert Path(filename).name == filename and filename.endswith('.jpg')
    url = 'https://s3.amazonaws.com/images.cocodataset.org/val2017/'+filename
    assert row['downloadUrl'] == url and len(row['sha256']) == 64
    path = destination/filename
    if path.exists():
        assert hashlib.sha256(path.read_bytes()).hexdigest() == row['sha256'], 'Existing fixture differs: '+filename
    else:
        for attempt in range(4):
            try:
                with urllib.request.urlopen(url, timeout=45) as response:
                    data = response.read(16*1024*1024+1)
                assert len(data) == row['bytes'] and hashlib.sha256(data).hexdigest() == row['sha256'], filename
                temp = path.with_suffix('.part')
                temp.write_bytes(data)
                os.replace(temp, path)
                break
            except Exception:
                if attempt == 3:
                    raise
                time.sleep(attempt+1)
    with Image.open(path) as image:
        assert image.format == 'JPEG' and image.size == (row['width'], row['height'])
        image.verify()
    return path.stat().st_size

total = 0
with ThreadPoolExecutor(max_workers=4) as pool:
    for number, future in enumerate(as_completed([pool.submit(prepare, row) for row in dataset['images']]), 1):
        total += future.result()
        if number % 100 == 0:
            print(f'Verified {number}/1000', flush=True)
report = dict(passed=True, images=1000, bytes=total, fixtureSha256=hashlib.sha256(source.read_bytes()).hexdigest(), imagesDistributed=False)
(work/'bilingual-media-preparation.json').write_text(json.dumps(report, indent=2)+'\n', encoding='utf-8')
print(json.dumps(report), flush=True)
