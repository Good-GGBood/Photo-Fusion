"""Generated photo for browser/service component verification, never personal media."""
from pathlib import Path
import hashlib,json,sqlite3,sys,time,uuid
from PIL import Image
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_file_plan import token,position
WORK=ROOT/'work/integration-phase9';manifest=WORK/'ui-fixture.json'
q=json.loads((ROOT/'work/desktop-host/qa.json').read_text());cfg=json.loads(Path(q['manifest']).read_text());cat=Catalog(cfg)
library=cfg['currentLibrary'];assert library=='one' and 'desktop-host' in cfg['statePath']
sha=lambda p:hashlib.sha256(Path(p).read_bytes()).hexdigest()
if sys.argv[1]=='create':
    assert not manifest.exists()
    baseline=[dict(id=p['id'],path=p['path'],sha=sha(p['path'])) for p in cat.photos()]
    with cat.db(library) as c:folder=dict(c.execute('SELECT * FROM afolders WHERE album_id=1 ORDER BY id LIMIT 1').fetchone())
    root=Path(folder['path']);assert root.resolve().is_relative_to((ROOT/'work').resolve())
    name='phase9-ui-'+uuid.uuid4().hex[:8]+'.jpg';path=root/name;Image.new('RGB',(320,240),(30,160,90)).save(path)
    target=root/('phase9-target-'+uuid.uuid4().hex[:8]);target.mkdir()
    with cat.db(library,True) as c:
        fid=c.execute('SELECT COALESCE(MAX(id),0)+1 FROM afolders').fetchone()[0]
        c.execute('INSERT INTO afolders(id,album_id,name,path) VALUES(?,?,?,?)',(fid,folder['album_id'],target.name,str(target)))
        pid=c.execute('SELECT COALESCE(MAX(id),0)+1 FROM afiles').fetchone()[0]
        c.execute('INSERT INTO afiles(id,folder_id,name,size,file_type,created_at,modified_at,taken_date,width,height,comments) VALUES(?,?,?,?,1,?,?,?,320,240,?)',(pid,folder['id'],name,path.stat().st_size,int(time.time()),int(time.time()),int(time.time()),'Generated file UI fixture'))
    photo=next(p for p in cat.photos() if p['id']==pid)
    manifest.write_text(json.dumps(dict(photo_id=photo['uuid'],image_hash=photo['image_hash'],local_id=pid,incarnation=position(cat,photo)['incarnation'],target_folder=token(cat,library,fid),target_name=target.name,target_path=str(target),folder_id=fid,original_path=str(path),sha=sha(path),baseline=baseline)),encoding='utf-8')
    print('Created one generated UI fixture; existing photos retained')
else:
    value=json.loads(manifest.read_text());photo=next(p for p in cat.photos() if p['id']==value['local_id'])
    assert position(cat,photo)['incarnation']==value['incarnation'] and sha(photo['path'])==value['sha']
    assert Path(photo['path']).resolve().is_relative_to((ROOT/'work').resolve())
    Path(photo['path']).unlink()
    with cat.db(library,True) as c:
        c.execute('DELETE FROM afiles WHERE id=?',(value['local_id'],));c.execute('DELETE FROM afolders WHERE id=?',(value['folder_id'],))
    target=Path(value['target_path']);assert target.resolve().is_relative_to((ROOT/'work').resolve()) and not list(target.iterdir());target.rmdir()
    for original in value['baseline']:
        current=next(p for p in cat.photos() if p['id']==original['id']);assert current['path']==original['path'] and sha(current['path'])==original['sha']
    assert len(cat.photos())==len(value['baseline'])
    (WORK/'ui-cleanup.json').write_text(json.dumps(dict(passed=True,baselinePhotos=len(value['baseline']),allOriginalIdsPathsAndBytesPreserved=True)),encoding='utf-8')
    print('Generated UI photo removed; baseline IDs, paths and all original bytes preserved')
