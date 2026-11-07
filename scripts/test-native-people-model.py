"""Real bundled SCRFD/MobileFaceNet, native scanner/SQLite and native crops.

Requires the explicit ignored people_fixture test server. It is not a complete
Windows GUI E2E test; all sources are the isolated public QA fixtures.
"""
from pathlib import Path
import base64,hashlib,io,json,math,secrets,struct,sys,time,uuid
from PIL import Image
ROOT=Path(__file__).resolve().parents[1];WORK=ROOT/'work/integration-phase13'
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_native import call
from fusion_people import People

def main():
    spec=json.loads((WORK/'native-fixture-spec.json').read_text(encoding='utf-8'));native=Path(spec['work']);ready=json.loads((native/'native-ready-private.json').read_text(encoding='utf-8'))
    cfg=dict(secret=secrets.token_hex(32),statePath=str(native/'direct-host.db'),currentLibrary='one',cachePath=str(native/'direct-cache'),libraries=ready['libraries'],nativeBridge=ready['nativeBridge'])
    cat=Catalog(cfg);originals={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in native.rglob('*') if p.suffix.lower() in ('.jpg','.png')};config_path=Path(ready['appConfig']);config_bytes=config_path.read_bytes();checks=[];results=[]
    grant=dict(libraries=json.dumps(['one','two']))
    for photo in cat.photos(grant):
        result=call(cfg,'face_index_photo',dict(library=photo['library'],file_id=photo['id'],size=photo['size'],mtime=photo['modified_at']))
        print(photo['library'],photo['name'],result,flush=True);assert 'error' not in result,result
        expected=0 if photo['name']=='no-person.png' else 2 if photo['name']=='two-people.jpg' else 1
        assert result['faces']==expected,(photo['name'],result,expected);results.append(dict(library=photo['library'],name=photo['name'],faces=result['faces']))
        repeat=call(cfg,'face_index_photo',dict(library=photo['library'],file_id=photo['id'],size=photo['size'],mtime=photo['modified_at']))
        assert repeat['skipped'] and repeat['faces']==expected
    checks.append('Actual models detect one face in every public portrait/EXIF variant, two in the composite, none in the generated blank; retries do not duplicate detections')
    for lib,count in [('one',2),('two',1)]:
        job='people-real-model-'+uuid.uuid4().hex;deadline=time.monotonic()+90
        while True:
            value=call(cfg,'face_cluster',dict(library=lib,job_id=job))
            if value['state'] not in ('running','waiting'):break
            assert time.monotonic()<deadline;time.sleep(.1)
        assert value['state']=='done' and value['persons']==count,value
    data=People(cat,grant);photos=cat.photos(grant);by_name={p['name']:p for p in photos if p['library']=='one'}
    faces_by_photo={p['id']:[f for f in data.faces if f['library']=='one' and f['file_id']==p['id']] for p in by_name.values()}
    collins=faces_by_photo[by_name['collins-1.png']['id']][0];hopper=faces_by_photo[by_name['hopper-1.jpg']['id']][0]
    assert collins['person_id']!=hopper['person_id']
    assert {f['person_id'] for f in faces_by_photo[by_name['two-people.jpg']['id']]}=={collins['person_id'],hopper['person_id']}
    for name,photo in by_name.items():
        if name.startswith(('collins','hopper')):assert faces_by_photo[photo['id']][0]['person_id']==(collins if name.startswith('collins') else hopper)['person_id']
    checks.append('Real native clustering groups source variants consistently, separates the two public QA subjects and keeps both people in a shared photo distinct')
    cropped=WORK/'native-crops';cropped.mkdir(exist_ok=True)
    for face in data.faces:
        value=data.thumbnail(face['key']);image=Image.open(io.BytesIO(value));assert image.format=='JPEG' and 0<image.width<=200 and 0<image.height<=200
        (cropped/(face['library']+'-'+str(face['id'])+'.jpg')).write_bytes(value)
        with cat.db(face['library']) as c:blob=c.execute('SELECT embedding FROM faces WHERE id=?',(face['id'],)).fetchone()[0]
        assert len(blob)==2048;vector=struct.unpack('<512f',blob);assert all(math.isfinite(v) for v in vector) and abs(sum(v*v for v in vector)-1)<.01
    for prefix,reference in [('collins',collins),('hopper',hopper)]:
        before=People.location(reference)
        for name,photo in by_name.items():
            if name.startswith(prefix+'-exif'):
                after=People.location(faces_by_photo[photo['id']][0]);assert max(abs(before[k]-after[k]) for k in before)<.035,(name,before,after)
    checks.append('Every real face has a finite normalized 512-float native vector and a native cropped JPEG; oriented variants map to the same displayed face area')
    assert config_bytes==config_path.read_bytes();assert originals=={p:hashlib.sha256(Path(p).read_bytes()).hexdigest() for p in originals}
    checks.append('Explicit second-library inference/crops do not switch the desktop current library or alter original QA image bytes')
    report=dict(passed=True,checks=checks,detections=results,scope='Actual bundled models and native scanner/SQLite/crop/cluster bridge in explicit isolated Rust test harness; not full Windows app GUI E2E or a general recognition quality benchmark')
    (WORK/'real-model-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    for check in checks:print('PASS '+check,flush=True)
if __name__=='__main__':main()
