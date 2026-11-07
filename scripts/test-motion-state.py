"""Native catalog compatibility: unrelated JPEGs must not share visibility."""
from pathlib import Path
import hashlib,importlib.util,json,sys,uuid
ROOT=Path(__file__).resolve().parents[1];WORK=ROOT/'work/integration-phase12'/('motion-state-'+uuid.uuid4().hex[:8]);WORK.mkdir(parents=True)
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_conflicts import apply_metadata
from fusion_media import VIDEO
spec=importlib.util.spec_from_file_location('fixture',ROOT/'scripts/test-desktop-host.py');fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
source=WORK/'originals';upload=WORK/'upload';source.mkdir();upload.mkdir();database=WORK/'catalog.db';fixture.database(database,source,upload)
cat=Catalog(dict(statePath=str(WORK/'state.db'),currentLibrary='one',cachePath=str(WORK/'cache'),libraries=[dict(id='one',name='QA',database=str(database),uploadPath=str(upload))]))
before={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in source.iterdir()};checks=[]
with cat.db('one',True) as c:c.execute('UPDATE afiles SET content_identifier=?',('2'*48,))
p=next(p for p in cat.photos() if p['id']==1)
for writer in ('guarded','legacy'):
    set_value=(lambda value:apply_metadata(cat,[p],'hidden',value)) if writer=='guarded' else (lambda value:cat.set_state([p],'hidden',value))
    set_value(True)
    with cat.db('one') as c:assert [r[0] for r in c.execute('SELECT file_id FROM fusion_photo_state WHERE hidden=1')]==[1]
    set_value(False);checks.append(writer+' visibility excludes unrelated same-type photos with a legacy false identifier')
with cat.db('one',True) as c:c.execute('UPDATE afiles SET file_type=? WHERE id=3',(VIDEO,))
for writer in ('guarded','legacy'):
    set_value=(lambda value:apply_metadata(cat,[p],'hidden',value)) if writer=='guarded' else (lambda value:cat.set_state([p],'hidden',value))
    set_value(True)
    with cat.db('one') as c:assert {r[0] for r in c.execute('SELECT file_id FROM fusion_photo_state WHERE hidden=1')}=={1,3}
    set_value(False);checks.append(writer+' visibility still groups the image and video companion')
assert before=={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in source.iterdir()}
(ROOT/'work/integration-phase12/motion-state-report.json').write_text(json.dumps(dict(passed=True,checks=checks,originalBytesUnchanged=True),indent=2),encoding='utf-8')
print('PASS native motion visibility compatibility: '+str(len(checks)))
