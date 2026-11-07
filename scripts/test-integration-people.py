"""Real standalone HTTP, native model harness, catalog and review operations.

Run prepare-people-fixture.py and the explicit native people fixture, then
test-native-people-model.py first. Public/generated QA only; no GUI E2E claim.
"""
from pathlib import Path
import hashlib,json,os,secrets,sys,time,uuid
import requests
ROOT=Path(__file__).resolve().parents[1];WORK=ROOT/'work/integration-phase13'
sys.path.insert(0,str(ROOT/'mobile-client/apps/backend/scripts'));import smoke_standalone as smoke
sys.path.insert(0,str(ROOT/'deployment/librephotos'));from fusion_catalog import Catalog
from fusion_people import People

def main():
    native=Path(json.loads((WORK/'native-fixture-spec.json').read_text(encoding='utf-8'))['work'])
    ready=json.loads((native/'native-ready-private.json').read_text(encoding='utf-8'));work=WORK/('http-'+uuid.uuid4().hex[:8]);layout=smoke.Layout(work);layout.create()
    cfg=dict(secret=secrets.token_hex(32),statePath=str(work/'host.db'),currentLibrary='one',enabled=True,host='127.0.0.1',cachePath=str(work/'cache'),libraries=ready['libraries'],nativeBridge=ready['nativeBridge'],ownerScan=str(native/'one/originals'),ownerUpload=str(native/'one/upload'))
    manifest=work/'host-private.json';manifest.write_text(json.dumps(cfg),encoding='utf-8');web,*ports=smoke.free_ports(1+len(smoke.SERVICES));env=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)))
    env.update(DJANGO_SETTINGS_MODULE='fusion_settings',PHOTO_FUSION_HOST_CONFIG=str(manifest),ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
    def new_app():return smoke.App([str(ROOT/'src-tauri/resources/librephotos/librephotos.exe')],layout,env)
    app=new_app();desktop=smoke.Api(f'http://127.0.0.1:{web}');desktop.session.trust_env=False;desktop.session.headers['X-Photo-Fusion-Desktop']=cfg['secret']
    phone=smoke.Api(desktop.base_url);phone.session.trust_env=False;both=smoke.Api(desktop.base_url);both.session.trust_env=False;reader=smoke.Api(desktop.base_url);reader.session.trust_env=False
    cat=Catalog(cfg);checks=[];originals={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in native.rglob('*') if p.suffix.lower() in ('.jpg','.png') and 'originals' in p.parts}
    def passed(name):checks.append(name);print('PASS '+name,flush=True)
    def people(client=phone):return client.json('GET','/api/persons/')['results']
    def detail(wire):return phone.json('GET',f'/api/persons/{wire}/')
    def faces(wire=0,inferred=False):return phone.json('GET','/api/faces/',params=dict(person=wire,inferred=str(inferred).lower()))['results']
    def proof_face(f):return dict(faces={str(f['id']):f['fusion_revision']})
    def run_cluster():
        ack=desktop.json('POST','/api/trainfaces/',json={});deadline=time.monotonic()+90
        while True:
            job=next(j for j in desktop.json('GET','/api/jobs/')['results'] if j['job_id']==ack['job_id'])
            if job['finished']:assert not job['failed'] and not job['cancelled'],job;return job
            assert time.monotonic()<deadline,job;time.sleep(.25)
    try:
        app.start(web);smoke.wait_ready(app,desktop);desktop.json('GET','/api/fusion/desktop/')
        account=dict(username='people_phone',password=secrets.token_urlsafe(20),libraries=['one'],uploadLibrary='one',enabled=True,permissions=dict(upload=False,edit=True,delete=False))
        for api,name,libraries,edit in [(phone,'people_phone',['one'],True),(both,'people_both',['one','two'],True),(reader,'people_reader',['one'],False)]:
            value=dict(account,username=name,password=secrets.token_urlsafe(20),libraries=libraries,permissions=dict(upload=False,edit=edit,delete=False));desktop.json('POST','/api/fusion/accounts/',json=value)
            api.authenticate(api.json('POST','/api/auth/token/obtain/',json=value)['access'])
            if api is phone:account=value
        rows=people();assert len(rows)==2 and len(people(both))==3
        data=People(cat,dict(libraries=json.dumps(['one'])));reference=next(p for p in cat.photos(library_id='one') if p['name']=='collins-1.png');collins=next(f for f in data.faces if f['file_id']==reference['id']);wire=collins['person_id'];wire=next(p['wire'] for p in data.people if p['id']==wire)
        p=detail(wire);assert p['face_count']==5;ids=[];cursor=None
        while True:
            page=phone.json('GET',f'/api/persons/{wire}/photos/',params=dict(page_size=2,**(dict(cursor=cursor) if cursor else {})));ids.extend(r['id'] for r in page['results']);cursor=page['next_cursor']
            if not cursor:break
        assert len(ids)==len(set(ids))==5
        photo=phone.json('GET',f"/api/photos/{reference['uuid']}/");assert photo['people'] and photo['people'][0]['face_id']==collins['wire']
        assert len(phone.json('GET','/api/sync/persons/')['items'])==2 and phone.json('GET','/api/sync/counts/')['persons']==2
        private=next(p for p in people(both) if p['fusion_library']=='私有人物测试图库');assert phone.request('GET',f"/api/persons/{private['id']}/").status_code==403
        assert phone.request('GET',private['face_url']).status_code==403
        anonymous=requests.Session();anonymous.trust_env=False;assert anonymous.get(desktop.base_url+'/api/persons/',timeout=30).status_code in (401,403)
        passed('Actual model people, native memberships, paged photo UUIDs, viewer boxes and sync counts agree; private library and anonymous reads are denied')
        for person in rows:
            response=phone.request('GET',person['face_url']);assert response.ok and response.content.startswith(b'\xff\xd8') and len(response.content)<=150000
        before=phone.json('GET',f'/api/persons/{wire}/photos/',params=dict(page_size=2));payload=dict(newPersonName='人物同步验收甲',fusion_base_name=p['name'],fusion_operation_id='http-rename-'+uuid.uuid4().hex,fusion_preconditions=dict(persons={str(wire):p['fusion_revision']}))
        renamed=phone.json('PATCH',f'/api/persons/{wire}/',json=payload);assert renamed['id']==wire and detail(wire)['name']=='人物同步验收甲'
        assert phone.json('PATCH',f'/api/persons/{wire}/',json=payload)==renamed
        assert phone.request('GET',f'/api/persons/{wire}/photos/',params=dict(cursor=before['next_cursor'],page_size=2)).status_code==409
        assert reader.request('PATCH',f'/api/persons/{wire}/',json=dict(newPersonName='禁止写入')).status_code==403
        assert phone.request('POST','/api/trainfaces/',json={}).status_code==403
        passed('Authenticated native cropped avatars, idempotent rename, stale person cursor rejection and read-only/desktop-analysis permissions work over real HTTP')
        selected=next(f for f in faces(wire) if f['photo']!=reference['uuid']);old=selected
        reject=dict(face_ids=[selected['id']],person_name='Unknown - Other',fusion_preconditions=proof_face(selected),fusion_operation_id='http-reject-'+uuid.uuid4().hex)
        phone.json('POST','/api/labelfaces',json=reject);unknown=next(f for f in faces() if f['id']==selected['id']);assert unknown['person'] is None
        assert phone.request('POST','/api/labelfaces',json=dict(face_ids=[selected['id']],person_name='旧界面禁止覆盖',fusion_preconditions=proof_face(old))).status_code==409
        named=phone.json('POST','/api/labelfaces',json=dict(face_ids=[unknown['id']],person_name='临时待合并人物',fusion_preconditions=proof_face(unknown),fusion_operation_id='http-assign-'+uuid.uuid4().hex))['updated'][0]
        source=detail(named['person']);target=detail(wire);merge=dict(person=source['id'],fusion_operation_id='http-merge-'+uuid.uuid4().hex,fusion_preconditions=dict(persons={str(source['id']):source['fusion_revision'],str(wire):target['fusion_revision']}))
        phone.json('POST',f"/api/persons/{wire}/merge/",json=merge);assert detail(wire)['face_count']==5
        assert phone.request('GET',f"/api/persons/{source['id']}/").status_code==403
        job=run_cluster();assert job['job_type']==901 and detail(wire)['name']=='人物同步验收甲' and detail(wire)['face_count']==5
        assert next(f for f in faces(wire) if f['id']==selected['id'])['person_label_probability']==1
        passed('Real face rejection, explicit new identity, guarded merge and native re-clustering preserve the chosen person id, name and manual review')
        # A populated crop cache must not bypass current hidden-photo grants.
        selected=next(f for f in faces(wire) if f['photo']==reference['uuid']);key=selected['face_url'];assert phone.request('GET',key).ok
        phone.json('POST','/api/photosedit/hide/',json=dict(image_hashes=[reference['image_hash']],hidden=True))
        assert phone.request('GET',key).status_code==403 and detail(wire)['face_count']==4
        phone.json('POST','/api/photosedit/hide/',json=dict(image_hashes=[reference['image_hash']],hidden=False));assert detail(wire)['face_count']==5
        passed('Hidden and restored photos update person membership immediately; cached crops cannot bypass current photo visibility')
        saved=detail(wire);smoke.clean_up(app);app=new_app();app.start(web);smoke.wait_ready(app,desktop)
        assert detail(wire)['fusion_revision']==saved['fusion_revision'];assert phone.json('PATCH',f'/api/persons/{wire}/',json=payload)==renamed
        assert originals=={p:hashlib.sha256(Path(p).read_bytes()).hexdigest() for p in originals}
        passed('Standalone restart preserves native identities, review revisions and successful-operation receipts; original QA image bytes remain unchanged')
        (WORK/'qa-private.json').write_text(json.dumps(dict(work=str(work),manifest=str(manifest),url=desktop.base_url,account=account,personWire=wire),indent=2),encoding='utf-8')
        (WORK/'people-service-report.json').write_text(json.dumps(dict(passed=True,checks=checks,personWire=wire,photos=5,scope='Real standalone HTTP -> isolated native Rust model/cluster/crop harness and native catalogs; public/generated QA only, not a complete Windows GUI E2E test'),ensure_ascii=False,indent=2),encoding='utf-8')
    finally:smoke.clean_up(app)

if __name__=='__main__':main()
