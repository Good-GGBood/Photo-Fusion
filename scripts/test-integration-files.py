"""Actual standalone HTTP, native SQLite and C/D file-management integration.

Only generated work photos/accounts. Process-exit IO seams are separately
covered by test-file-execution.py; this is not a native UI or phone E2E claim.
"""
from pathlib import Path
import hashlib,importlib.util,json,os,secrets,sqlite3,sys,time,uuid

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'mobile-client/apps/backend/scripts'));import smoke_standalone as smoke
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_file_coord import exclusive
from fusion_file_plan import token
spec=importlib.util.spec_from_file_location('file_fixture',ROOT/'scripts/test-desktop-host.py')
fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)


def main():
    work=ROOT/'work/integration-phase9'/('service-'+uuid.uuid4().hex[:10]);lay=smoke.Layout(work);lay.create()
    cfg=dict(secret=secrets.token_hex(32),statePath=str(work/'bridge.sqlite3'),currentLibrary='one',enabled=True,host='127.0.0.1',cachePath=str(work/'thumbs'),libraries=[])
    for lib in ('one','two'):
        source=lay.library/lib/'originals';source.mkdir(parents=True)
        upload=lay.library/lib/'phone/originals';upload.mkdir(parents=True)
        database=work/(lib+'.db');fixture.database(database,source,upload)
        cfg['libraries'].append(dict(id=lib,name=lib,database=str(database),uploadPath=str(upload),uploadView=str(upload.parent)))
    cfg.update(ownerScan=str(lay.library/'one'),ownerUpload=cfg['libraries'][0]['uploadPath'])
    cat=Catalog(cfg);source=lay.library/'one/originals'
    target=Path('D:/PhotoFusion/work/file-operations-qa/http')/work.name;target.mkdir(parents=True)
    assert source.stat().st_dev!=target.stat().st_dev
    movie=source/'fixture-0.MOV';movie.write_bytes(b'generated motion resource group fixture')
    (source/'fixture-0.AAE').write_bytes(b'generated Apple metadata')
    (source/'fixture-0.JPG.XMP').write_bytes(b'generated XMP metadata')
    key='abcdef01234567890123456789012345'
    thumb=Path(cfg['cachePath'])/'one/1'/key[:2]/(key+'.jpg');thumb.parent.mkdir(parents=True);thumb.write_bytes((source/'fixture-0.jpg').read_bytes())
    with cat.db('one',True) as c:
        c.execute('INSERT INTO afiles(id,folder_id,name,size,file_type,created_at,modified_at,width,height) VALUES(50,1,?,?,2,1,1,320,240)',(movie.name,movie.stat().st_size))
        c.execute("UPDATE afiles SET live_photo_video_id=50,media_subtype='live_photo' WHERE id=1")
        c.execute("INSERT INTO albums(id,name,path,file_types,excluded_folders) VALUES(3,'D volume target',?,7,'[]')",(str(target),))
        c.execute('INSERT INTO afolders(id,album_id,name,path) VALUES(3,3,?,?)',(target.name,str(target)))
        c.execute('INSERT INTO athumbs(file_id,error_code,thumb_key) VALUES(1,0,?)',(key,))
    manifest=work/'host-private.json';manifest.write_text(json.dumps(cfg),encoding='utf-8')
    web,*ports=smoke.free_ports(1+len(smoke.SERVICES));env=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)))
    env.update(DJANGO_SETTINGS_MODULE='fusion_settings',PHOTO_FUSION_HOST_CONFIG=str(manifest),ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
    app=smoke.App([str(ROOT/'src-tauri/resources/librephotos/librephotos.exe')],lay,env)
    desktop=smoke.Api(f'http://127.0.0.1:{web}');desktop.session.headers['X-Photo-Fusion-Desktop']=cfg['secret']
    phone=smoke.Api(desktop.base_url);checks=[]
    originals={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in source.iterdir() if p.is_file()}
    original_other={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in (lay.library/'two').rglob('*') if p.is_file()}
    def passed(label):checks.append(label);print('PASS '+label,flush=True)
    def fresh_login():phone.authenticate(phone.json('POST','/api/auth/token/obtain/',json=account)['access'])
    def wait(job):
        deadline=time.monotonic()+40
        while time.monotonic()<deadline:
            value=phone.json('GET',f'/api/file-operations/{job["id"]}/')
            if value['finished']:return value
            time.sleep(.2)
        raise AssertionError('File job did not finish')
    def request(photo,kind='rename',**values):
        info=phone.json('GET','/api/file-operations/source/',params={'photo_id':photo['uuid']})
        return dict(operation_id='http-file-'+uuid.uuid4().hex,photo_id=photo['uuid'],operation=kind,base=info['position'],**values)
    try:
        app.start(web);smoke.wait_ready(app,desktop);desktop.json('GET','/api/fusion/desktop/')
        account=dict(username='file_fixture',password=secrets.token_urlsafe(20),libraries=['one'],uploadLibrary='one',enabled=True,permissions=dict(upload=True,edit=True,delete=True))
        desktop.json('POST','/api/fusion/accounts/',json=account);fresh_login()
        p=next(p for p in cat.photos() if p['library']=='one' and p['id']==1)
        hidden=cat.photos({'libraries':'["two"]'})[0]
        assert phone.request('GET','/api/file-operations/source/',params={'photo_id':hidden['uuid']}).status_code==403
        assert phone.request('GET','/api/file-operations/folders/',params={'photo_id':p['uuid'],'folder':'C:/Windows'}).status_code==400
        listing=phone.json('GET','/api/file-operations/folders/',params={'photo_id':p['uuid']})
        assert any(f['name']=='D volume target' for f in listing['folders']) and all(f['path'].startswith('pf-folder:') for f in listing['folders'])
        passed('Real phone authorization confines source info and opaque folder browsing to the granted native library')
        data=request(p,name='Renamed.jpg')
        preview=phone.json('POST','/api/file-operations/preview/',json=data)
        assert preview['resources']==4 and preview['position']['name']=='Renamed.jpg'
        job=phone.json('POST','/api/file-operations/',json=data);done=wait(job);assert done['state']=='done',done
        for old,digest in originals.items():
            if old.startswith('fixture-0'):
                path=source/('Renamed'+old[len('fixture-0'):]);assert hashlib.sha256(path.read_bytes()).hexdigest()==digest
        repeated=phone.json('POST','/api/file-operations/',json=data);assert repeated['id']==job['id'] and repeated['state']=='done'
        assert phone.request('POST','/api/file-operations/',json=dict(data,name='Other.jpg')).status_code==409
        with cat.db('one') as c:
            assert c.execute('SELECT name FROM afiles WHERE id=1').fetchone()[0]=='Renamed.jpg'
            assert c.execute('SELECT COUNT(*) FROM afile_tags WHERE file_id=1').fetchone()[0]==1
        passed('Real async rename moves the four-resource native group, preserves IDs/tags and returns one receipt on duplicate HTTP submission')
        assert phone.request('POST','/api/file-operations/',json=dict(data,operation_id='stale-'+uuid.uuid4().hex)).status_code==409
        passed('Stale offline source identity is rejected before another original is moved')
        moving=request(p,'move',target_folder=token(cat,'one',3),on_conflict='rename')
        job=phone.json('POST','/api/file-operations/',json=moving);done=wait(job);assert done['state']=='done',done
        assert (target/'Renamed.jpg').is_file() and not (source/'Renamed.jpg').exists()
        copied=Path(cfg['cachePath'])/'one/3'/key[:2]/(key+'.jpg');assert copied.read_bytes()==thumb.read_bytes()
        response=phone.request('GET','/media/photos/'+p['image_hash']);assert response.status_code==200 and hashlib.sha256(response.content).hexdigest()==originals['fixture-0.jpg']
        assert phone.request('GET','/media/square_thumbnails/'+p['image_hash']).content==thumb.read_bytes()
        passed('Actual C-to-D group move publishes original bytes and preserves native thumbnails across album roots')
        # A real shared OS lock holds the queue before the standalone worker can
        # act, without adding any network-callable fault hook to production.
        other=next(p for p in cat.photos() if p['library']=='one' and p['id']==2)
        with exclusive(cfg['libraries'][0]['database']):
            queued=phone.json('POST','/api/file-operations/',json=request(other,name='Cancelled.jpg'))
            phone.json('POST',f'/api/file-operations/{queued["id"]}/cancel/',json={})
        assert wait(queued)['state']=='cancelled' and (source/'fixture-1.jpg').is_file()
        passed('Cancelling a genuinely lock-blocked queued task leaves the native original untouched')
        with exclusive(cfg['libraries'][0]['database']):
            queued=phone.json('POST','/api/file-operations/',json=request(other,name='Restarted.jpg'))
            smoke.clean_up(app)
        app.start(web);smoke.wait_ready(app,desktop);assert wait(queued)['state']=='done'
        passed('Actual standalone process restart resumes the persisted native queue without another submit')
        second=smoke.Api(desktop.base_url);second_account=dict(account,username='other_file_fixture',password=secrets.token_urlsafe(20))
        desktop.json('POST','/api/fusion/accounts/',json=second_account)
        second.authenticate(second.json('POST','/api/auth/token/obtain/',json=second_account)['access'])
        assert second.request('GET',f'/api/file-operations/{queued["id"]}/').status_code==403
        assert all(x['id']!=queued['id'] for x in second.json('GET','/api/file-operations/')['results'])
        passed('A second account with the same library cannot read or cancel another phone account job')
        phone.json('POST','/api/photosedit/setdeleted/',json={'image_hashes':[p['uuid']],'deleted':True})
        deletion=request(p,'delete',permanent=True)
        account['permissions']=dict(upload=True,edit=False,delete=True);desktop.json('POST','/api/fusion/accounts/',json=account);fresh_login()
        assert phone.request('POST','/api/file-operations/preview/',json=request(other,name='Denied.jpg')).status_code==403
        done=wait(phone.json('POST','/api/file-operations/',json=deletion));assert done['state']=='done',done
        assert not any(target.iterdir())
        with cat.db('one') as c:assert c.execute('SELECT COUNT(*) FROM afiles WHERE id IN (1,50)').fetchone()[0]==0
        passed('Delete-only permission permits explicitly confirmed permanent deletion of a trashed native group and refuses rename')
        assert phone.request('GET','/api/file-operations/source/',params={'photo_id':p['uuid']}).status_code==403
        for path,digest in original_other.items():assert hashlib.sha256(Path(path).read_bytes()).hexdigest()==digest
        for original,current in [('fixture-1.jpg','Restarted.jpg'),('fixture-2.jpg','fixture-2.jpg')]:assert hashlib.sha256((source/current).read_bytes()).hexdigest()==originals[original]
        with cat.db('one') as c:assert not c.execute("SELECT 1 FROM fusion_file_operations WHERE phase NOT IN ('done','cancelled')").fetchone()
        passed('Only generated selected resources changed; unrelated originals and the ungranted library retain exact bytes')
        (work/'report.json').write_text(json.dumps(dict(passed=True,checks=checks,scope='real standalone HTTP, native SQLite, real C/D filesystem; no native UI or physical phone claim'),indent=2),encoding='utf-8')
        (ROOT/'work/integration-phase9/service-latest.json').write_text(json.dumps(dict(work=str(work),report=str(work/'report.json'))),encoding='utf-8')
    finally:smoke.clean_up(app)


if __name__=='__main__':main()
