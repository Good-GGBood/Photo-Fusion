"""Pinned public portraits for isolated real-model QA; never uses personal media.

NASA Eileen Collins: skimage v0.25.2, public domain per its data documentation.
Grace Hopper: Matplotlib v3.10.7, US Navy portrait NH 96920-KN; credit NHHC.
Use for local software testing only; no training, endorsement or product art.
The native ignored test reads the generated spec via FUSION_PEOPLE_FIXTURE.
"""
from pathlib import Path
import hashlib,json,urllib.request,uuid
from PIL import Image,ImageEnhance

ROOT=Path(__file__).resolve().parents[1];PHASE=ROOT/'work/integration-phase13'
SOURCES=[
    ('astronaut.png','https://raw.githubusercontent.com/scikit-image/scikit-image/v0.25.2/skimage/data/astronaut.png','88431cd9653ccd539741b555fb0a46b61558b301d4110412b5bc28b5e3ea6cb5','https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.astronaut'),
    ('grace_hopper.jpg','https://raw.githubusercontent.com/matplotlib/matplotlib/v3.10.7/lib/matplotlib/mpl-data/sample_data/grace_hopper.jpg','a8ca6d734765703b09728ab47fe59f473d93ae3967fc24c7c0288c3c7adb7130','https://www.history.navy.mil/content/history/nhhc/browse-by-topic/people/namesakes/grace-hopper.html'),
]

def prepare():
    downloads=PHASE/'portraits';downloads.mkdir(parents=True,exist_ok=True);sources=[]
    for name,url,digest,provenance in SOURCES:
        path=downloads/name
        if not path.is_file():
            with urllib.request.urlopen(url,timeout=45) as response:data=response.read(2000001)
            if len(data)>2000000 or hashlib.sha256(data).hexdigest()!=digest:raise ValueError('Public QA portrait checksum mismatch')
            temporary=path.with_suffix(path.suffix+'.download');temporary.write_bytes(data);temporary.replace(path)
        if hashlib.sha256(path.read_bytes()).hexdigest()!=digest:raise ValueError('Cached public QA portrait checksum mismatch')
        sources.append(dict(file=name,url=url,provenance=provenance,sha256=digest,purpose='Isolated local software QA only; no endorsement and no training.'))
    (downloads/'sources.json').write_text(json.dumps(sources,indent=2),encoding='utf-8')
    inputs=PHASE/'inputs';one=inputs/'one';one.mkdir(parents=True,exist_ok=True);two=inputs/'two';two.mkdir(exist_ok=True)
    collins=Image.open(downloads/'astronaut.png').convert('RGB');hopper=Image.open(downloads/'grace_hopper.jpg').convert('RGB')
    collins.save(one/'collins-1.png');ImageEnhance.Brightness(collins).enhance(.92).save(one/'collins-2.jpg',quality=96)
    hopper.save(one/'hopper-1.jpg',quality=96);ImageEnhance.Brightness(hopper).enhance(1.04).save(one/'hopper-2.jpg',quality=96)
    for image,prefix,orientation,transpose in [(collins,'collins',6,Image.Transpose.ROTATE_90),(collins,'collins',2,Image.Transpose.FLIP_LEFT_RIGHT),(hopper,'hopper',8,Image.Transpose.ROTATE_270)]:
        exif=Image.Exif();exif[274]=orientation
        image.transpose(transpose).save(one/f'{prefix}-exif-{orientation}.jpg',quality=97,exif=exif)
    combined=Image.new('RGB',(1024,600),'#777777');combined.paste(collins,(0,0));combined.paste(hopper,(512,0));combined.save(one/'two-people.jpg',quality=97)
    Image.new('RGB',(400,300),'#777777').save(one/'no-person.png');collins.save(two/'private-collins.png')
    (PHASE/'portrait-inputs.json').write_text(json.dumps({str(p.relative_to(PHASE)):hashlib.sha256(p.read_bytes()).hexdigest() for p in inputs.rglob('*') if p.is_file()},indent=2),encoding='utf-8')
    work=PHASE/('native-fixture-'+uuid.uuid4().hex[:8]);work.mkdir()
    (PHASE/'native-fixture-spec.json').write_text(json.dumps(dict(work=str(work),inputs=str(inputs),models=str(ROOT/'src-tauri/resources/models')),indent=2),encoding='utf-8')
    print('Prepared 10 public/derived QA photographs and a fresh isolated native fixture spec')

if __name__=='__main__':prepare()
