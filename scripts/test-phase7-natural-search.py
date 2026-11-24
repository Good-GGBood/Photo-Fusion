"""Phase 7: actual fixed-model natural-photo benchmark through native and frozen HTTP.

The ten supplied public images are encoded by the existing native ONNX engine;
this is not a generated-vector or semantic-quality claim. The fixture uses the
native service's validated work/phase7 generated fixture root.
"""
from pathlib import Path
import argparse, hashlib, json, os, secrets, shutil, subprocess, sys, time, uuid, math
from PIL import Image
R=Path(__file__).resolve().parents[1]
W=R/'work/phase7'
DATA=R/'work/handoff-input/phase7/PHOTO-DATASET.json'
NATIVE_W=W
sys.path.insert(0,str(R/'deployment/librephotos'))
from fusion_native import call, NativeUnavailable
from fusion_catalog import Catalog
import fusion_analysis as analysis
sys.path.insert(0,str(R/'mobile-client/apps/backend/scripts'))
import smoke_standalone as smoke
read=lambda p:json.loads(Path(p).read_text(encoding='utf-8-sig'))
sha=lambda p:hashlib.sha256(Path(p).read_bytes()).hexdigest()

def wait(fn,label,seconds=240):
    end=time.monotonic()+seconds
    while time.monotonic()<end:
        value=fn()
        if value:return value
        time.sleep(.2)
    raise AssertionError('Timed out '+label)

def main(binary):
    dataset=read(DATA); photos=dataset['photos']; queries=[q for q in dataset['queries'] if q['language']=='en']
    for row in photos:
        source=R/row['path']; assert source.is_file() and sha(source)==row['sha256'],row['id']
    home=NATIVE_W/('native-search-phase7-'+uuid.uuid4().hex[:8]);native=home/'native';native.mkdir(parents=True)
    # One authorized library contains all ten originals. A second library gets
    # two public copies to exercise ID/permission isolation without new media.
    for lib in ('one','two'):(native/lib/'upload').mkdir(parents=True)
    for row in photos:
        shutil.copy2(R/row['path'],native/'one'/'upload'/Path(row['path']).name)
    for row in photos[:2]:shutil.copy2(R/row['path'],native/'two'/'upload'/('other-'+Path(row['path']).name))
    spec=home/'spec.json';spec.write_text(json.dumps({'work':str(native.resolve()),'resources':str((R/'src-tauri/resources/models').resolve())}),encoding='utf-8')
    env={**os.environ,'FUSION_SEMANTIC_FIXTURE':str(spec.resolve()),'PATH':str(binary.parent.parent)+';'+os.environ['PATH']}
    process=None;app=None;log=(home/'native.log').open('ab')
    checks=[]
    def passed(text):checks.append(text);print('PASS '+text,flush=True)
    def start_native():
        nonlocal process
        stop=native/'native.stop'
        if stop.exists():stop.unlink()
        ready=native/'native-ready-private.json';prior=ready.stat().st_mtime_ns if ready.exists() else 0
        process=subprocess.Popen([str(binary),'t_cloud::semantic_fixture::shared_semantic_real_native_fixture_service','--exact','--ignored','--nocapture','--test-threads=1'],cwd=R/'src-tauri',env=env,stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
        def poll():
            if process.poll() is not None:raise AssertionError((home/'native.log').read_text(errors='replace')[-4000:])
            return read(ready) if ready.exists() and ready.stat().st_mtime_ns>prior else None
        return wait(poll,'native ONNX service',240)
    def stop_native():
        if process is not None and process.poll() is None:
            (native/'native.stop').write_text('stop');process.wait(timeout=45)
    try:
        ready=start_native()
        for lib in ready['libraries']:lib['database']=lib['database'].removeprefix('\\\\?\\')
        cfg={'secret':secrets.token_hex(32),'statePath':str((home/'host.db').resolve()),'currentLibrary':'one','enabled':True,'host':'127.0.0.1','cachePath':ready['cachePath'],'libraries':ready['libraries'],'nativeBridge':ready['nativeBridge'],'ffmpeg':str(R/'src-tauri/resources/ffmpeg/ffmpeg-x86_64-pc-windows-msvc.exe'),'ownerScan':str(native/'one'),'ownerUpload':str(native/'one'/'upload')}
        manifest=home/'host-private.json';manifest.write_text(json.dumps(cfg),encoding='utf-8');cat=Catalog(cfg)
        assert call(cfg,'status')['loaded'] is True
        one=cat.photos({'libraries':'["one"]'});two=cat.photos({'libraries':'["two"]'})
        assert len(one)==10 and len(two)==2
        job=analysis.enqueue(cat,'one',1,one)
        while analysis._step(cat):pass
        job2=analysis.enqueue(cat,'two',1,two)
        while analysis._step(cat):pass
        # Refresh version/incarnation snapshots after the worker commits each vector.
        # The pre-index catalog rows intentionally become stale at this point.
        one=cat.photos({'libraries':'["one"]'});two=cat.photos({'libraries':'["two"]'})
        with cat.db('one') as c:encoded=c.execute('SELECT COUNT(*) FROM afiles WHERE length(embeds)=2048').fetchone()[0]
        assert encoded==10
        passed('10 supplied natural originals were decoded and encoded by actual native ONNX into the existing afiles index')
        vectors={p['id']:True for p in one}
        result_rows=[]
        per_query=[]
        for query in queries:
            text=query['text']; embedding=call(cfg,'search_text',{'text':text})
            assert embedding['supported'] is True and len(embedding['embedding'])==512
            scope=[{'id':p['id'],'version':str(p['version']),'incarnation':p['incarnation']} for p in one]
            ranked=call(cfg,'search_topk',{'library':'one','embedding':embedding['embedding'],'scope':scope,'limit':10})
            by_id={p['id']:p for p in one}
            top=[{'photoId':Path(by_id[item['id']]['name']).stem,'path':by_id[item['id']]['name'],'id':item['id'],'uuid':by_id[item['id']]['uuid'],'score':item['score']} for item in ranked['items']]
            relevant=set(query['expectedRelevantIds']);hit1=bool(top and top[0]['photoId'] in relevant);hit3=any(item['photoId'] in relevant for item in top[:3]);rr=next((1/(i+1) for i,item in enumerate(top) if item['photoId'] in relevant),0)
            per_query.append({'id':query['id'],'text':text,'expectedRelevantIds':query['expectedRelevantIds'],'topK':top[:10],'recallAt1':int(hit1),'recallAt3':int(hit3),'mrr':rr})
        metrics={'queries':len(per_query),'recallAt1':sum(q['recallAt1'] for q in per_query)/len(per_query),'recallAt3':sum(q['recallAt3'] for q in per_query)/len(per_query),'mrr':sum(q['mrr'] for q in per_query)/len(per_query)}
        passed('Fixed English queries produced native TopK scores and explicit photo ID/path mappings; Recall@1/3 and MRR were computed without changing queries or candidates')
        zh=call(cfg,'search_text',{'text':'宇航员肖像'});assert zh['supported'] is False and zh.get('reason')=='unsupported_language'
        passed('Chinese query is reported as unsupported_language by the default model; no Chinese quality score is claimed')
        # Frozen service/HTTP mapping and authorization check.
        layout=smoke.Layout(home/'http');layout.create();web,*ports=smoke.free_ports(1+len(smoke.SERVICES));httpenv=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)))
        httpenv.update(DJANGO_SETTINGS_MODULE='fusion_settings',PHOTO_FUSION_HOST_CONFIG=str(manifest.resolve()),ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
        app=smoke.App([str(R/'src-tauri/resources/librephotos/librephotos.exe')],layout,httpenv);desktop=smoke.Api(f'http://127.0.0.1:{web}');desktop.session.trust_env=False;desktop.session.headers['X-Photo-Fusion-Desktop']=cfg['secret'];app.start(web);smoke.wait_ready(app,desktop)
        owner=desktop.json('GET','/api/fusion/desktop/')['user'];password=secrets.token_urlsafe(20)
        phone_user=desktop.json('POST','/api/fusion/accounts/',json={'username':'phase7-natural-phone','password':password,'libraries':['one'],'uploadLibrary':'one','enabled':True})
        both_user=desktop.json('POST','/api/fusion/accounts/',json={'username':'phase7-natural-both','password':password,'libraries':['one','two'],'uploadLibrary':'one','enabled':True})
        phone=smoke.Api(desktop.base_url);phone.session.trust_env=False;phone.authenticate(phone.json('POST','/api/auth/token/obtain/',json={'username':'phase7-natural-phone','password':password})['access'])
        both=smoke.Api(desktop.base_url);both.session.trust_env=False;both.authenticate(both.json('POST','/api/auth/token/obtain/',json={'username':'phase7-natural-both','password':password})['access'])
        for api,user in ((desktop,owner),(phone,phone_user),(both,both_user)):api.json('PATCH',f'/api/user/{user["id"]}/',json={'semantic_search_topk':100})
        http_query=queries[0]['text'];phone_result=phone.json('GET','/api/photos/searchlist/',params={'search':http_query});both_result=both.json('GET','/api/photos/searchlist/',params={'search':http_query})
        allowed_one={p['uuid'] for p in one};allowed_two={p['uuid'] for p in two}
        assert all(row['id'] in allowed_one for row in phone_result['results']);assert any(row['id'] in allowed_two for row in both_result['results']) or not allowed_two
        assert not ({row['id'] for row in phone_result['results']} & allowed_two)
        passed('Frozen HTTP desktop/phone search maps native IDs to UUIDs and excludes the ungranted second library from the phone result')
        report={'dataset':dataset['dataset'],'sourceHashesVerified':True,'encodedNaturalPhotos':encoded,'syntheticVectors':0,'model':{'visionKey':call(cfg,'status')['vision_key'],'dimensions':512,'provider':'native loaded ONNX fixture service'},'queries':per_query,'metrics':metrics,'http':{'phoneOnlyLibraryResults':len(phone_result['results']),'multiLibraryResults':len(both_result['results']),'unauthorizedIntersection':len({row['id'] for row in phone_result['results']} & allowed_two)},'checks':checks,'nativeBinary':str(binary),'nativeBinarySha256':sha(binary),'actualNativeOnnx':True,'actualFrozenHttp':True,'nativeWindowIpc':False,'physicalPhone':False,'qualityScope':'Ten public samples; not general relevance acceptance.','work':str(home)}
        report['inputManifestSha256']=sha(DATA)
        report['model']['files']={name:sha(R/'src-tauri/resources/models'/name) for name in ['vision_model.onnx','text_model.onnx','tokenizer.json']}
        report['model']['executionProviderConfiguration']='ORT default CPU; no accelerator provider registered by load_session'
        report['model']['preprocessing']={'version':'photo-fusion-clip-image-preprocessing-v1','resize':[224,224],'filter':'Triangle','rgbScale':255,'mean':[0.48145466,0.4578275,0.40821073],'std':[0.26862954,0.26130258,0.27577711]}
        report['sourceFiles']={name:sha(R/name) for name in ['src-tauri/src/t_ai.rs','src-tauri/src/t_cloud/semantic_fixture.rs','src-tauri/src/t_fixture.rs','src-tauri/src/t_sqlite.rs','src-vite/src/fusion/catalog-query.json','deployment/librephotos/fusion_semantic.py'] if (R/name).is_file()}
        with cat.db('one') as c:
            report['vectorSha256']={str(row['id']):hashlib.sha256(row['embeds']).hexdigest() for row in c.execute('SELECT id,embeds FROM afiles WHERE length(embeds)=2048 ORDER BY id')}
        out=W/'natural-benchmark-report.json';out.write_text(json.dumps(report,indent=2,ensure_ascii=False),encoding='utf-8');print('COMPLETE',len(checks),'checks; report='+str(out),flush=True)
    finally:
        if app is not None:smoke.clean_up(app)
        stop_native();log.close()

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('binary',type=Path);args=parser.parse_args();main(args.binary.resolve())
