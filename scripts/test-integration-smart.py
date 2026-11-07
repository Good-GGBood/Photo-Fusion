"""Real standalone HTTP -> private native Rust rule harness -> native SQLite.

Start the explicitly ignored Rust smart_native_fixture_service first. It uses
the shipped rule dispatcher/query builder, fresh native schemas and the real
scanner. This is not a complete Windows GUI end-to-end test.
"""
from pathlib import Path
import hashlib,json,os,secrets,sys,time,uuid
import requests
ROOT=Path(__file__).resolve().parents[1];WORK=ROOT/'work/integration-phase12';NATIVE=Path(json.loads((WORK/'native-fixture/input-private.json').read_text(encoding='utf-8'))['work'])
sys.path.insert(0,str(ROOT/'mobile-client/apps/backend/scripts'));import smoke_standalone as smoke
sys.path.insert(0,str(ROOT/'deployment/librephotos'));from fusion_catalog import Catalog

def main():
    ready=json.loads((NATIVE/'native-ready-private.json').read_text(encoding='utf-8'));work=WORK/('http-'+uuid.uuid4().hex[:8]);layout=smoke.Layout(work);layout.create()
    cfg=dict(secret=secrets.token_hex(32),statePath=str(work/'host.db'),currentLibrary='one',enabled=True,host='127.0.0.1',cachePath=str(work/'cache'),libraries=ready['libraries'],nativeBridge=ready['nativeBridge'],ownerScan=str(NATIVE/'one'),ownerUpload=str(NATIVE/'one/upload'))
    manifest=work/'host-private.json';manifest.write_text(json.dumps(cfg),encoding='utf-8');web,*ports=smoke.free_ports(1+len(smoke.SERVICES));env=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)))
    env.update(DJANGO_SETTINGS_MODULE='fusion_settings',PHOTO_FUSION_HOST_CONFIG=str(manifest),ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
    app=smoke.App([str(ROOT/'src-tauri/resources/librephotos/librephotos.exe')],layout,env);desktop=smoke.Api(f'http://127.0.0.1:{web}');desktop.session.trust_env=False;desktop.session.headers['X-Photo-Fusion-Desktop']=cfg['secret'];phone=smoke.Api(desktop.base_url);phone.session.trust_env=False;both=smoke.Api(desktop.base_url);both.session.trust_env=False
    cat=Catalog(cfg);checks=[];originals={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in NATIVE.rglob('*.jpg')};native_config=Path(ready['appConfig']);config_bytes=native_config.read_bytes()
    def passed(name):checks.append(name);print('PASS '+name,flush=True)
    def listing(cursor=None,client=phone):return client.json('GET','/api/smart-albums/',params=dict(page_size=5,**(dict(cursor=cursor) if cursor else {})))
    try:
        app.start(web);smoke.wait_ready(app,desktop);desktop.json('GET','/api/fusion/desktop/')
        account=dict(username='rule_phone',password=secrets.token_urlsafe(20),libraries=['one'],uploadLibrary='one',enabled=True,permissions=dict(upload=False,edit=True,delete=False));desktop.json('POST','/api/fusion/accounts/',json=account);phone.authenticate(phone.json('POST','/api/auth/token/obtain/',json=account)['access'])
        other=dict(account,username='rule_both',password=secrets.token_urlsafe(20),libraries=['one','two']);desktop.json('POST','/api/fusion/accounts/',json=other);both.authenticate(both.json('POST','/api/auth/token/obtain/',json=other)['access'])
        first=listing();second=listing(first['next_cursor']);third=listing(second['next_cursor']);assert [len(p['results']) for p in [first,second,third]]==[5,5,2] and third['next_cursor'] is None and first['count']==12
        rows=first['results']+second['results']+third['results'];assert len({r['id'] for r in rows})==12 and all(r['library_name']=='规则测试图库' for r in rows)
        favorite=next(r for r in rows if r['title']=='收藏的照片');travel=next(r for r in rows if r['title']=='旅行标签');broken=next(r for r in rows if r['title']=='失效规则示例');assert favorite['photo_count']==67 and travel['photo_count']==3 and broken['photo_count'] is None and broken['error']
        passed('Real native definitions, counts/covers and 5/5/2 signed pages; invalid rules remain explicit errors')
        union=[];cursor=None
        while True:
            value=listing(cursor,both);union+=value['results'];cursor=value['next_cursor']
            if not cursor:break
        private=next(r for r in union if r['library_name']=='私有测试图库');assert len(union)==13
        assert phone.request('GET',f"/api/smart-albums/{private['id']}/").status_code==403
        assert phone.request('GET','/api/smart-albums/',params=dict(cursor=listing(client=both)['next_cursor'])).status_code==400
        assert requests.get(phone.base_url+'/api/smart-albums/',timeout=30).status_code in (401,403)
        passed('Authorized multi-library results stay separate; another library, account cursor and anonymous reads are denied')
        wire=favorite['id'];path=f'/api/smart-albums/{wire}/';page=phone.json('GET',path,params=dict(page_size=2));ids=[];cursor=None
        while True:
            value=phone.json('GET',path,params=dict(page_size=10,**(dict(cursor=cursor) if cursor else {})));ids.extend(p['id'] for p in value['results']);cursor=value['next_cursor']
            if not cursor:break
        with cat.db('one') as c:expected={p['uuid'] for p in cat.photos(library_id='one') if p['id'] in {r[0] for r in c.execute('SELECT id FROM afiles WHERE is_favorite=1')}}
        assert len(ids)==67 and len(set(ids))==67 and set(ids)==expected
        assert page['album']['rules'][0]['field']=='favorite'
        passed('Actual native SQL membership matches every returned UUID across 67 paginated photos and the original rule definition')
        target=cat.photo(page['results'][0]['id'])
        with cat.db('one',True) as c:c.execute('UPDATE afiles SET is_favorite=0 WHERE id=?',(target['id'],))
        assert phone.request('GET',path,params=dict(cursor=page['next_cursor'])).status_code==409
        assert phone.json('GET',path)['photo_count']==66
        with cat.db('one',True) as c:c.execute('UPDATE afiles SET is_favorite=1 WHERE id=?',(target['id'],))
        passed('A real native favorite change updates live membership and invalidates the previous result cursor')
        assert phone.request('GET','/api/smart-albums/',params=dict(cursor=first['next_cursor']+'tampered')).status_code==400
        assert phone.request('GET',path,params=dict(page_size=1001)).status_code==400
        assert phone.request('POST',path,json={}).status_code==405
        assert native_config.read_bytes()==config_bytes
        passed('Cursor tampering, oversized pages and phone rule mutation are rejected without changing desktop definitions')
        stable=listing();config=json.loads(config_bytes);album=config['libraries'][0]['state']['smartAlbums'][0];album['name']='电脑修改规则标题';temporary=native_config.with_suffix('.test-tmp');temporary.write_text(json.dumps(config,ensure_ascii=False),encoding='utf-8');temporary.replace(native_config)
        assert phone.request('GET','/api/smart-albums/',params=dict(cursor=stable['next_cursor'])).status_code==409
        assert listing()['results'][0]['title']=='电脑修改规则标题'
        temporary.write_bytes(config_bytes);temporary.replace(native_config)
        passed('Native desktop definition changes appear immediately and reject old list cursors')
        events=phone.json('GET','/api/albums/auto/list/')['results'];assert len(events)==1 and events[0]['photo_count']==3;event=events[0];event_id=event['id'];event_path=f'/api/albums/auto/{event_id}/';detail=phone.json('GET',event_path);assert len(detail['photos'])==3
        feed=phone.json('GET','/api/sync/albums/auto/');assert len(feed['items'])==1 and set(feed['items'][0]['photo_ids'])=={p['id'] for p in detail['photos']}
        assert phone.json('GET','/api/sync/counts/')['auto_albums']==1
        passed('Existing native event collections provide the LP event list/detail, full membership feed and matching count')
        hidden=cat.photo(detail['photos'][0]['id']);phone.json('POST','/api/photosedit/hide/',json=dict(image_hashes=[hidden['image_hash']],hidden=True))
        assert len(phone.json('GET',event_path)['photos'])==2 and phone.json('GET','/api/sync/albums/auto/')['items'][0]['photo_count']==2
        phone.json('POST','/api/photosedit/hide/',json=dict(image_hashes=[hidden['image_hash']],hidden=False));assert len(phone.json('GET',event_path)['photos'])==3
        union_events=both.json('GET','/api/albums/auto/list/')['results'];private_event=next(e for e in union_events if e['id']!=event_id);assert phone.request('GET',f"/api/albums/auto/{private_event['id']}/").status_code==403
        passed('Event membership follows native hidden/restored state and rejects ungranted event albums')
        saved=phone.json('GET',path,params=dict(page_size=2));smoke.clean_up(app);app=smoke.App([str(ROOT/'src-tauri/resources/librephotos/librephotos.exe')],layout,env);app.start(web);smoke.wait_ready(app,desktop)
        assert phone.json('GET',path,params=dict(cursor=saved['next_cursor'],page_size=2))['album']['id']==wire
        passed('Standalone restart retains smart wire ids, signed cursor validity and the same native rule source')
        for name,digest in originals.items():assert hashlib.sha256(Path(name).read_bytes()).hexdigest()==digest
        assert native_config.read_bytes()==config_bytes
        passed('Generated original image bytes and native desktop definitions remain unchanged after all checks')
        (WORK/'qa-private.json').write_text(json.dumps(dict(work=str(work),manifest=str(manifest),url=desktop.base_url,account=account),indent=2),encoding='utf-8')
        (WORK/'smart-service-report.json').write_text(json.dumps(dict(passed=True,checks=checks,wire=wire,travelWire=travel['id'],eventWire=event_id,nativeImages=len(originals),scope='Real standalone HTTP -> private bridge integration harness -> the actual native Rust rule dispatcher/SQL/scanner and native SQLite. Generated libraries only; no personal writes and not complete Windows GUI E2E.'),ensure_ascii=False,indent=2),encoding='utf-8')
        (WORK/'smart-api-responses.json').write_text(json.dumps(dict(list=listing(),photos=phone.json('GET',path),eventList=phone.json('GET','/api/albums/auto/list/'),event=phone.json('GET',event_path),eventFeed=phone.json('GET','/api/sync/albums/auto/')),ensure_ascii=False,indent=2),encoding='utf-8')
    finally:
        if native_config.read_bytes()!=config_bytes:
            temporary=native_config.with_suffix('.test-tmp');temporary.write_bytes(config_bytes);temporary.replace(native_config)
        smoke.clean_up(app)

if __name__=='__main__':main()
