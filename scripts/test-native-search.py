"""Real loaded ONNX + native ranking + frozen HTTP in generated libraries only.

This is a native/service integration test, not Tauri-window or physical-phone
acceptance. Solid-colour originals test provenance/identity, not search quality.
"""
from pathlib import Path
import argparse,hashlib,json,os,secrets,sqlite3,subprocess,sys,time,uuid
from PIL import Image
R=Path(__file__).resolve().parents[1];W=R/'work/phase5/native-search'
sys.path.insert(0,str(R/'deployment/librephotos'))
from fusion_native import call,NativeUnavailable,search
from fusion_catalog import Catalog
import fusion_analysis as analysis
sys.path.insert(0,str(R/'mobile-client/apps/backend/scripts'));import smoke_standalone as smoke
read=lambda p:json.loads(Path(p).read_text(encoding='utf-8-sig'))
sha=lambda p:hashlib.sha256(Path(p).read_bytes()).hexdigest()

def wait(fn,label,seconds=180):
    until=time.monotonic()+seconds
    while time.monotonic()<until:
        result=fn()
        if result:return result
        time.sleep(.2)
    raise AssertionError('Timed out '+label)

def main(binary,skip_legacy_upgrade=False):
    home=W/('native-search-'+uuid.uuid4().hex[:8]);native=home/'native';native.mkdir(parents=True)
    for lib in ['one','two']:
        upload=native/lib/'upload';upload.mkdir(parents=True)
        for number,color in enumerate(['red','green','blue']):Image.new('RGB',(320,240),color).save(upload/f'原片{number}.BMP')
    spec=home/'spec.json';spec.write_text(json.dumps(dict(work=str(native.resolve()),resources=str((R/'src-tauri/resources/models').resolve()))))
    env={**os.environ,'FUSION_SEMANTIC_FIXTURE':str(spec.resolve()),'PATH':str(binary.parent.parent)+';'+os.environ['PATH']}
    process=None;app=None;log=(home/'native.log').open('ab');checks=[]
    def passed(label):checks.append(label);print('PASS',label,flush=True)
    def start_native():
        nonlocal process
        stop=native/'native.stop'
        if stop.exists():stop.unlink()
        ready=native/'native-ready-private.json';prior=ready.stat().st_mtime_ns if ready.exists() else 0
        process=subprocess.Popen([str(binary),'t_cloud::semantic_fixture::shared_semantic_real_native_fixture_service','--exact','--ignored','--nocapture','--test-threads=1'],cwd=R/'src-tauri',env=env,stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
        def poll():
            if process.poll() is not None:raise AssertionError((home/'native.log').read_text(errors='replace')[-3000:])
            return read(ready) if ready.exists() and ready.stat().st_mtime_ns>prior else None
        return wait(poll,'real native model')
    def stop_native():
        if process is not None and process.poll() is None:(native/'native.stop').write_text('stop');process.wait(timeout=45)
    try:
        ready=start_native()
        for lib in ready['libraries']:lib['database']=lib['database'].removeprefix('\\\\?\\')
        cfg=dict(secret=secrets.token_hex(32),statePath=str((home/'host.db').resolve()),currentLibrary='one',enabled=True,host='127.0.0.1',cachePath=ready['cachePath'],libraries=ready['libraries'],nativeBridge=ready['nativeBridge'],ffmpeg=str(R/'src-tauri/resources/ffmpeg/ffmpeg-x86_64-pc-windows-msvc.exe'),ownerScan=str(native/'one'),ownerUpload=ready['libraries'][0]['uploadPath'])
        manifest=home/'host-private.json';manifest.write_text(json.dumps(cfg),encoding='utf-8');cat=Catalog(cfg)
        expected_version=read(R/'src-tauri/tauri.conf.json')['version']
        assert call(cfg,'status')['version']==expected_version
        if skip_legacy_upgrade:
            print('SKIP legacy frozen queue upgrade: explicitly excluded; historical runtime/reports not required',flush=True)
        else:
            from test_analysis_plan_native import run as probe_queue_upgrade
            probe_queue_upgrade(cfg,cat,home,binary)
        layout=smoke.Layout(home/'http');layout.create();web,*ports=smoke.free_ports(1+len(smoke.SERVICES));httpenv=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)))
        httpenv.update(DJANGO_SETTINGS_MODULE='fusion_settings',PHOTO_FUSION_HOST_CONFIG=str(manifest.resolve()),ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
        app=smoke.App([str(R/'src-tauri/resources/librephotos/librephotos.exe')],layout,httpenv);desktop=smoke.Api(f'http://127.0.0.1:{web}');desktop.session.trust_env=False;desktop.session.headers['X-Photo-Fusion-Desktop']=cfg['secret'];app.start(web);smoke.wait_ready(app,desktop)
        owner=desktop.json('GET','/api/fusion/desktop/')['user'];password=secrets.token_hex(16)
        user=desktop.json('POST','/api/fusion/accounts/',json=dict(username='searchphone',password=password,libraries=['one'],uploadLibrary='one',enabled=True))
        phone=smoke.Api(desktop.base_url);phone.session.trust_env=False
        token=phone.json('POST','/api/auth/token/obtain/',json=dict(username='searchphone',password=password));phone.session.headers['Authorization']='Bearer '+token['access']
        multi_user=desktop.json('POST','/api/fusion/accounts/',json=dict(username='searchboth',password=password,libraries=['one','two'],uploadLibrary='one',enabled=True))
        multi=smoke.Api(desktop.base_url);multi.session.trust_env=False
        token=multi.json('POST','/api/auth/token/obtain/',json=dict(username='searchboth',password=password));multi.session.headers['Authorization']='Bearer '+token['access']
        multi.json('PATCH',f'/api/user/{multi_user["id"]}/',json=dict(semantic_search_topk=100))
        for api,uid in [(desktop,owner['id']),(phone,user['id'])]:api.json('PATCH',f'/api/user/{uid}/',json=dict(semantic_search_topk=100))
        query='a colourful landscape photograph'
        empty=phone.json('GET','/api/photos/searchlist/',params=dict(search=query));assert empty['results']==[] and empty['fusion_search']['reason']=='no_index'
        passed('No valid shared index is distinguished from unsupported language, with metadata fallback')
        for lib in ['one','two']:
            analysis.enqueue(cat,lib,owner['id'])
            while analysis._step(cat):pass
        assert all(len(p['incarnation'])==32 for p in cat.photos())
        for lib in ['one','two']:
            with cat.db(lib) as c:assert c.execute('SELECT count(*) FROM afiles WHERE length(embeds)=2048').fetchone()[0]==3
        cat.setting('native_analysis_enabled',{})
        cat.setting('native_scenes_enabled',{'one':False,'two':False})
        # Real hashes over generated originals, recorded in the existing
        # legacy-upload alias table; this is a mapping fixture, not an upload
        # transport acceptance. UUID and user-specific image_hash both matter.
        aliases={}
        with cat.state() as c:
            for lib in ['one','two']:
                p=next(p for p in cat.photos({'libraries':json.dumps([lib])}) if p['library']==lib)
                md5=hashlib.md5(Path(p['path']).read_bytes()).hexdigest();aliases[lib]=(p['uuid'],md5)
                c.execute('INSERT OR REPLACE INTO content_hashes VALUES (?,?,?,?,?)',(lib,p['id'],md5,p['size'],p['modified_at']))
        passed('Six generated originals are decoded and indexed by real native ONNX in the existing afiles index')
        unsupported='不存在的主题'+uuid.uuid4().hex
        for api in [desktop,phone]:
            result=api.json('GET','/api/photos/searchlist/',params=dict(search=unsupported));assert result['results']==[] and result['fusion_search']['reason']=='unsupported_language' and result['fusion_search']['active_model']==0
        accented=call(cfg,'search_text',dict(text='café à vélo'));assert accented['supported'] is True and len(accented['embedding'])==512
        selected=next(p for p in cat.photos() if p['library']=='one')
        def phone_ref(p):return next(q['image_hash'] for q in cat.photos(cat.grant(user['id']),True) if q['uuid']==p['uuid'])
        phone.json('POST','/api/photosedit/savecaption/',json=dict(image_hash=phone_ref(selected),caption=unsupported))
        result=phone.json('GET','/api/photos/searchlist/',params=dict(search=unsupported));assert [p['id'] for p in result['results']]==[selected['uuid']] and result['fusion_search']['reason']=='unsupported_language'
        passed('Default-model Chinese returns no unrelated semantic rows; Chinese captions remain searchable on desktop/phone; accented Latin uses actual model')
        originals=cat.photos({'libraries':'["one","two"]'});by={(p['library'],p['id']):p for p in originals};ranked=[]
        for lib in ['one','two']:
            reference=call(cfg,'search_fixture_reference',dict(library=lib,text=query));assert reference['current_library']=='one'
            ranked.extend((score,lib,id) for id,score in reference['ranks'])
        ranked.sort(key=lambda row:(-row[0],row[1],row[2]));expected=[by[(lib,id)]['uuid'] for _,lib,id in ranked]
        a=desktop.json('GET','/api/photos/searchlist/',params=dict(search=query));b=phone.json('GET','/api/photos/searchlist/',params=dict(search=query))
        both=multi.json('GET','/api/photos/searchlist/',params=dict(search=query))['results'];assert [p['id'] for p in both]==expected
        for lib,(identity,md5) in aliases.items():assert next(p for p in both if p['id']==identity)['image_hash']==md5+str(multi_user['id'])
        expected_phone=[by[(lib,id)]['uuid'] for _,lib,id in ranked if lib=='one'];assert [p['id'] for p in b['results']]==expected_phone
        assert next(p for p in b['results'] if p['id']==aliases['one'][0])['image_hash']==aliases['one'][1]+str(user['id'])
        assert [p['id'] for p in a['results']]==expected_phone
        second_user=desktop.json('POST','/api/fusion/accounts/',json=dict(username='searchsecond',password=password,libraries=['two'],uploadLibrary='two',enabled=True))
        second_phone=smoke.Api(desktop.base_url);second_phone.session.trust_env=False
        token=second_phone.json('POST','/api/auth/token/obtain/',json=dict(username='searchsecond',password=password));second_phone.session.headers['Authorization']='Bearer '+token['access']
        second_phone.json('PATCH',f'/api/user/{second_user["id"]}/',json=dict(semantic_search_topk=100))
        expected_second=[by[(lib,id)]['uuid'] for _,lib,id in ranked if lib=='two']
        second_result=second_phone.json('GET','/api/photos/searchlist/',params=dict(search=query))['results'];assert [p['id'] for p in second_result]==expected_second
        assert a['fusion_search']['mode']==b['fusion_search']['mode']=='semantic'
        passed('Desktop and authenticated phone preserve native f32 scores/numeric-ID ties, real UUID mapping and per-account library scope; querying second library never changes active library')
        last=next(by[(lib,id)] for _,lib,id in reversed(ranked) if lib=='one')
        phone.json('POST','/api/photosedit/savecaption/',json=dict(image_hash=phone_ref(last),caption=query))
        value=phone.json('GET','/api/photos/searchlist/',params=dict(search=query))
        assert [p['id'] for p in value['results']]==[last['uuid']]+[id for id in expected_phone if id!=last['uuid']]
        phone.json('POST','/api/photosedit/savecaption/',json=dict(image_hash=phone_ref(last),caption=last['comments'] or ''))
        passed('Metadata matches stay first and semantic rows are appended without duplicates')
        # Authorization must precede TopK. Hide the best two rows only in QA.
        hidden=[id for _,lib,id in ranked if lib=='one'][:2]
        with cat.db('one',True) as c:
            for id in hidden:c.execute('INSERT INTO fusion_photo_state(file_id,hidden) VALUES (?,1) ON CONFLICT(file_id) DO UPDATE SET hidden=1',(id,))
        phone.json('PATCH',f'/api/user/{user["id"]}/',json=dict(semantic_search_topk=100))
        result=phone.json('GET','/api/photos/searchlist/',params=dict(search=query));remaining=[by[('one',id)]['uuid'] for _,lib,id in ranked if lib=='one' and id not in hidden];assert [p['id'] for p in result['results']]==remaining[:1]
        passed('Hidden and ungranted results cannot consume the phone TopK allowance')
        # Metadata mode remains each caller's choice; it does not invoke AI.
        phone.json('PATCH',f'/api/user/{user["id"]}/',json=dict(semantic_search_topk=0))
        value=phone.json('GET','/api/photos/searchlist/',params=dict(search=query));assert value['results']==[] and 'fusion_search' not in value
        assert desktop.json('GET',f'/api/user/{owner["id"]}/')['semantic_search_topk']==100
        passed('Search-mode choices remain independent between desktop owner and phone account')
        # Real native paging over copied vectors: synthetic catalog rows, not
        # a claim that ten thousand real photos were scanned or inferred.
        with cat.db('two',True) as c:
            columns=[r[1] for r in c.execute('PRAGMA table_info(afiles)') if r[1]!='id'];source=c.execute('SELECT '+','.join('"'+v+'"' for v in columns)+' FROM afiles ORDER BY id LIMIT 1').fetchone();values=list(source)
            for n in range(10002):
                row=values.copy();row[columns.index('name')]=f'Synthetic-{n}.BMP';c.execute('INSERT INTO afiles('+','.join('"'+v+'"' for v in columns)+') VALUES ('+','.join('?' for _ in columns)+')',row)
        vector=call(cfg,'search_text',dict(text=query))['embedding'];payload=dict(library='two',embedding=vector,limit=1000)
        call(cfg,'search_fixture_metrics',dict(reset=True))
        first=call(cfg,'search_rank',payload);all_items=list(first['items'])
        for offset in range(1000,10005,1000):
            page=call(cfg,'search_rank',dict(payload,offset=offset,stamp=first['stamp']));assert page['count']==10005
            all_items.extend(page['items'])
        assert first['count']==10005 and len(all_items)==10005 and len({p['id'] for p in all_items})==10005
        legacy_visits=call(cfg,'search_fixture_metrics',dict(reset=True))['scoreVisits'];assert legacy_visits==110055
        eligible=cat.photos(cat.grant(second_user['id']));by_id={p['id']:p['uuid'] for p in eligible};assert len(eligible)==10005
        scoped=search(cfg,cat,eligible,query,100,grant=cat.grant(second_user['id']))
        scoped_visits=call(cfg,'search_fixture_metrics',dict(reset=True))['scoreVisits'];assert scoped_visits==10005
        assert [p['uuid'] for p in scoped]==[by_id[p['id']] for p in all_items[:100]]
        stale_scope=[dict(id=p['id'],version=str(p['version']),incarnation=p['incarnation']) for p in eligible[:1000]]
        stale_scope[-1]['version']=str(int(stale_scope[-1]['version'])+1)
        try:call(cfg,'search_topk',dict(payload,scope=stale_scope,limit=1));raise AssertionError('Unranked stale scope row accepted')
        except NativeUnavailable:pass
        passed('Exact scoped TopK matches all10005 synthetic rows; each authorized vector is scored once instead of eleven times; even unranked stale scope rows are rejected')
        with cat.db('two',True) as c:c.execute("UPDATE afiles SET comments='Changed during paging' WHERE id=(SELECT MIN(id) FROM afiles)")
        try:call(cfg,'search_rank',dict(payload,offset=1000,stamp=first['stamp']));raise AssertionError('Stale page accepted')
        except NativeUnavailable:pass
        try:call(cfg,'search_rank',dict(payload,library='foreign'));raise AssertionError('Foreign library accepted')
        except NativeUnavailable:pass
        passed('Actual native pages cover10005 synthetic catalog rows without gaps/duplicates, and reject stale revisions and unknown libraries')
        keep=[p['id'] for p in all_items[-5:]]
        with cat.db('two',True) as c:
            c.execute('INSERT INTO fusion_photo_state(file_id,hidden) SELECT id,1 FROM afiles WHERE id NOT IN ('+','.join('?' for _ in keep)+') ON CONFLICT(file_id) DO UPDATE SET hidden=1',keep)
        remaining_two={p['id']:p['uuid'] for p in cat.photos(cat.grant(second_user['id']))};assert len(remaining_two)==5
        value=second_phone.json('GET','/api/photos/searchlist/',params=dict(search=query))
        assert [p['id'] for p in value['results']]==[remaining_two[id] for id in keep]
        passed('Real phone TopK100 excludes10000 hidden synthetic candidates before truncation and retains all5 authorized tail results')
        # Desktop source function surfaces stale mappings rather than relabeling
        # a changed incarnation. Wrap transport to create a real SQLite edit.
        import fusion_native
        real=fusion_native.call;changed=False;visible=cat.photos({'libraries':'["one"]'})[0]
        def mutate(config,action,payload=None):
            nonlocal changed
            value=real(config,action,payload)
            if action in ('search_rank','search_topk') and not changed:
                changed=True
                with cat.db('one',True) as c:c.execute("UPDATE afiles SET comments='Concurrent edit' WHERE id=?",(visible['id'],))
            return value
        fusion_native.call=mutate
        try:
            try:search(cfg,cat,cat.photos({'libraries':'["one"]'}),query,100);raise AssertionError('Stale mapping returned')
            except NativeUnavailable:pass
        finally:fusion_native.call=real
        passed('An actual concurrent native metadata edit invalidates the search before final ID publication')
        phone.json('PATCH',f'/api/user/{user["id"]}/',json=dict(semantic_search_topk=100));stop_native()
        value=phone.json('GET','/api/photos/searchlist/',params=dict(search='Concurrent edit'));assert value['fusion_search']['reason']=='native_unavailable' and [p['id'] for p in value['results']]==[visible['uuid']]
        ready=start_native();cfg['nativeBridge']=ready['nativeBridge'];manifest.write_text(json.dumps(cfg),encoding='utf-8')
        result=phone.json('GET','/api/photos/searchlist/',params=dict(search=query));assert result['fusion_search']['mode']=='semantic' and [p['id'] for p in result['results']]==remaining
        passed('Refused native bridge retains metadata search; real native restart recovers semantic search using the existing phone token')
        (W/'mobile-task-http-fixture.json').write_text(json.dumps(multi.json('GET','/api/jobs/')),encoding='utf-8')
        report=dict(passed=True,checks=checks,nativeVersion=expected_version,legacyUpgradeVerified=not skip_legacy_upgrade,nativeBinary=str(binary),nativeBinarySha256=sha(binary),actualNativeOnnx=True,actualFrozenHttp=True,generatedOriginals=6,syntheticPagingRows=10005,legacyScoreVisits=legacy_visits,scopedScoreVisits=scoped_visits,actualNativeRestart=True,personalWrites=False,physicalPhone=False,nativeWindowIpc=False,qualityBenchmark=False,work=str(home),scope=__doc__)
        (W/'native-search-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8');print('COMPLETE',len(checks),'native search checks',flush=True)
    finally:
        if app is not None:smoke.clean_up(app)
        stop_native();log.close()

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary',type=Path)
    parser.add_argument('--skip-legacy-upgrade',action='store_true',help='Only run current search integration; explicitly exclude the old 0.46 frozen queue upgrade requiring historical runtime/reports')
    args=parser.parse_args()
    main(args.binary.resolve(),args.skip_legacy_upgrade)
