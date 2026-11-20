"""Actual Rust decoder/ONNX, original PF SQLite and frozen LibrePhotos HTTP.

Generated originals, isolated app identifier and accounts only. The bounded
native test bridge is not Tauri window IPC or physical-phone acceptance.
"""
from pathlib import Path
import argparse,hashlib,json,math,os,secrets,sqlite3,struct,subprocess,sys,time,uuid
from PIL import Image
R=Path(__file__).resolve().parents[1];W=R/'work/phase5/native-semantic'
sys.path.insert(0,str(R/'deployment/librephotos'))
import fusion_analysis as analysis
import fusion_semantic as semantic
from fusion_catalog import Catalog
from fusion_native import call,image_analysis,NativeUnavailable
sys.path.insert(0,str(R/'mobile-client/apps/backend/scripts'));import smoke_standalone as smoke

def read(p):return json.loads(Path(p).read_text(encoding='utf-8-sig'))
def sha(p):
    with Path(p).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def wait(fn,label,seconds=150):
    until=time.monotonic()+seconds
    while time.monotonic()<until:
        value=fn()
        if value:return value
        time.sleep(.2)
    raise AssertionError('Timed out '+label)

def main(binary):
    work=W/('native-semantic-'+uuid.uuid4().hex[:8]);native=work/'native';native.mkdir(parents=True)
    for lib in ['one','two']:
        upload=native/lib/'upload';upload.mkdir(parents=True)
        for name,color in [('红色原片.BMP','red'),('绿色原片.BMP','green'),('蓝色原片.BMP','blue')]:
            path=upload/name;Image.new('RGB',(320,240),color).save(path);os.utime(path,ns=(1700000000000000000,1700000000000000000))
    spec=work/'native-spec.json';spec.write_text(json.dumps(dict(work=str(native.resolve()),resources=str((R/'src-tauri/resources/models').resolve()))))
    env={**os.environ,'FUSION_SEMANTIC_FIXTURE':str(spec.resolve()),'PATH':str(binary.parent.parent)+';'+os.environ['PATH']}
    log=(work/'native.log').open('ab');process=None;app=None;checks=[]
    def passed(label):checks.append(label);print('PASS',label,flush=True)
    def start_native():
        nonlocal process
        stop=native/'native.stop'
        if stop.exists():stop.unlink()
        ready=native/'native-ready-private.json';prior=ready.stat().st_mtime_ns if ready.exists() else 0
        process=subprocess.Popen([str(binary),'t_cloud::semantic_fixture::shared_semantic_real_native_fixture_service','--exact','--ignored','--nocapture','--test-threads=1'],cwd=R/'src-tauri',env=env,stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
        def ready_now():
            if process.poll() is not None:raise AssertionError((work/'native.log').read_text(errors='replace')[-3500:])
            return read(ready) if ready.exists() and ready.stat().st_mtime_ns>prior else None
        return wait(ready_now,'real model fixture',180)
    def stop_native():
        if process is not None and process.poll() is None:(native/'native.stop').write_text('stop');process.wait(timeout=45)
    try:
        ready=start_native()
        # The fixture canonicalizes its allowed root (Windows adds an extended
        # path prefix). SQLite URI authorities cannot encode that prefix; use
        # the equivalent ordinary path for the driver's DB connection only.
        for lib in ready['libraries']:lib['database']=lib['database'].removeprefix('\\\\?\\')
        cfg=dict(secret=secrets.token_hex(32),statePath=str((work/'host.db').resolve()),currentLibrary='one',enabled=True,host='127.0.0.1',cachePath=ready['cachePath'],libraries=ready['libraries'],nativeBridge=ready['nativeBridge'],ffmpeg=str(R/'src-tauri/resources/ffmpeg/ffmpeg-x86_64-pc-windows-msvc.exe'),ownerScan=str(native/'one'),ownerUpload=ready['libraries'][0]['uploadPath'])
        manifest=work/'host-private.json'
        def save():manifest.write_text(json.dumps(cfg),encoding='utf-8')
        save();cat=Catalog(cfg);photos=cat.photos();assert len(photos)==3
        status=call(cfg,'status');key=status['vision_key'];assert len(key)==64 and status['loaded']
        first=next(p for p in photos if p['name']=='红色原片.BMP');job=analysis.enqueue(cat,'one',1,[first]);analysis._step(cat)
        def vector(p):
            with cat.db(p['library']) as c:return c.execute('SELECT embeds FROM afiles WHERE id=?',(p['id'],)).fetchone()[0]
        def row(job):
            with cat.state() as c:return dict(c.execute('SELECT * FROM analysis_jobs WHERE id=?',(job['id'],)).fetchone())
        assert row(job)['state']=='done';initial=vector(first);assert len(initial)==512*4
        with cat.state() as c:seen=dict(c.execute('SELECT * FROM analysis_seen WHERE library=? AND file_id=?',('one',first['id'])).fetchone())
        preview=call(cfg,'semantic_preview',dict(library='one',file_id=first['id'],size=first['size'],mtime=first['modified_at'],incarnation=first['incarnation'],content_sha256=sha(first['path'])))
        actual,actualkey=image_analysis(cfg,Path(preview['path']).read_bytes());assert initial==struct.pack('<'+'f'*len(actual),*actual) and actualkey==seen['vision_key']==key
        passed('Real native decoder and loaded ONNX produce byte-identical512D vectors in the existing PF afiles index with source/model provenance')
        original=Path(first['path']);stat=original.stat()
        with cat.db('one',True) as c:c.execute('INSERT OR REPLACE INTO athumbs(file_id,error_code,thumb_data) VALUES (?,0,?)',(first['id'],b'deliberately stale cached thumbnail'))
        Image.new('RGB',(320,240),'blue').save(original);os.utime(original,ns=(stat.st_atime_ns,stat.st_mtime_ns));assert original.stat().st_size==first['size'] and original.stat().st_mtime_ns==stat.st_mtime_ns
        analysis._automatic(cat,1)
        while analysis._step(cat):pass
        changed=vector(first);assert changed and changed!=initial
        preview2=call(cfg,'semantic_preview',dict(library='one',file_id=first['id'],size=first['size'],mtime=first['modified_at'],incarnation=first['incarnation'],content_sha256=sha(original)))
        expected,newkey=image_analysis(cfg,Path(preview2['path']).read_bytes());assert preview2['key']!=preview['key'] and changed==struct.pack('<'+'f'*len(expected),*expected)
        passed('An in-place same-size/same-mtime original edit is detected by actual NTFS change time and re-encoded from fresh native original pixels despite a stale thumbnail')
        second=next(p for p in cat.photos() if p['name']=='绿色原片.BMP')
        with cat.db('one',True) as c:c.execute('UPDATE afiles SET embeds=NULL WHERE id=?',(second['id'],))
        job=analysis.enqueue(cat,'one',1,[second]);real=semantic.image_analysis
        def cancel_after_real(config,data):
            result=real(config,data);analysis.cancel(cat,job['id'],{'one'});return result
        semantic.image_analysis=cancel_after_real
        try:analysis._step(cat)
        finally:semantic.image_analysis=real
        assert row(job)['state']=='cancelled' and vector(second) is None
        passed('Cancellation after actual ONNX inference prevents vector publication and preserves the cancelled durable receipt')
        # Recreate the same numeric native ID after real inference. The new
        # incarnation must not receive the old result, even with equal bytes.
        third=next(p for p in cat.photos() if p['name']=='蓝色原片.BMP')
        with cat.db('one',True) as c:c.execute('UPDATE afiles SET embeds=NULL WHERE id=?',(third['id'],))
        job=analysis.enqueue(cat,'one',1,[third])
        def reuse_after_real(config,data):
            result=real(config,data)
            with cat.db('one',True) as c:
                values=dict(c.execute('SELECT * FROM afiles WHERE id=?',(third['id'],)).fetchone());c.execute('DELETE FROM afiles WHERE id=?',(third['id'],));c.execute('INSERT INTO afiles('+','.join(values)+') VALUES ('+','.join('?' for _ in values)+')',tuple(values.values()))
            return result
        semantic.image_analysis=reuse_after_real
        try:analysis._step(cat)
        finally:semantic.image_analysis=real
        assert row(job)['state']=='failed' and vector(third) is None
        passed('A native ID deleted/recreated after real inference keeps its new incarnation and receives no old vector')
        # One real process dies after ONNX returns but before SQL publication.
        fresh=next(p for p in cat.photos() if p['id']==third['id']);job=analysis.enqueue(cat,'one',1,[fresh]);save()
        child=subprocess.run([sys.executable,str(Path(__file__).resolve()),'--child-manifest',str(manifest)],capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW)
        assert child.returncode==73 and row(job)['state']=='running' and vector(fresh) is None,(child.returncode,child.stderr[-1000:])
        with cat.state() as c:c.execute('UPDATE analysis_jobs SET updated=0 WHERE id=?',(job['id'],))
        # Start frozen HTTP with a real refused bridge, preserving the job.
        native_bridge=cfg['nativeBridge'];cfg['nativeBridge']={**native_bridge,'port':smoke.free_ports(1)[0]};save()
        layout=smoke.Layout(work/'http');layout.create();web,*ports=smoke.free_ports(1+len(smoke.SERVICES));http_env=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)))
        http_env.update(DJANGO_SETTINGS_MODULE='fusion_settings',PHOTO_FUSION_HOST_CONFIG=str(manifest.resolve()),ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
        desktop=smoke.Api(f'http://127.0.0.1:{web}');desktop.session.trust_env=False;desktop.session.headers['X-Photo-Fusion-Desktop']=cfg['secret'];phone=smoke.Api(desktop.base_url);phone.session.trust_env=False
        app=smoke.App([str(R/'src-tauri/resources/librephotos/librephotos.exe')],layout,http_env);app.start(web);smoke.wait_ready(app,desktop)
        wait(lambda:row(job)['last_error'],'real bridge error from frozen worker')
        assert row(job)['cursor']==0 and vector(fresh) is None
        account=dict(username='semantic_phone_qa',password=secrets.token_urlsafe(22),libraries=['one'],uploadLibrary='one',enabled=True,permissions=dict(upload=False,edit=False,delete=False,share=False));user=desktop.json('POST','/api/fusion/accounts/',json=account);token=phone.json('POST','/api/auth/token/obtain/',json=account)['access'];phone.authenticate(token)
        oldpid=process.pid;smoke.clean_up(app);app=None;stop_native();ready=start_native();assert process.pid!=oldpid
        cfg['nativeBridge']=ready['nativeBridge'];save();app=smoke.App([str(R/'src-tauri/resources/librephotos/librephotos.exe')],layout,http_env);app.start(web);smoke.wait_ready(app,desktop)
        wait(lambda:row(job)['state']=='done','same receipt after native+HTTP restart');assert row(job)['cursor']==1 and vector(fresh)
        assert len(phone.json('GET','/api/sync/photos/')['items'])==3
        passed('Actual process exit after inference plus refused bridge preserves the cursor; native/frozen HTTP restart resumes the same job and phone token')
        incoming=Path(cfg['libraries'][0]['uploadPath'])/'新进入原图库.jpg';Image.new('RGB',(420,300),'yellow').save(incoming)
        def new_indexed():
            items=[p for p in Catalog(cfg).photos() if p['name']==incoming.name]
            return items[0] if items and vector(items[0]) else None
        added=wait(new_indexed,'new native local import automatically indexed')
        assert incoming.read_bytes() and len(phone.json('GET','/api/sync/photos/')['items'])==4
        with cat.state() as c:
            assert c.execute('SELECT provenance FROM analysis_seen WHERE library=? AND file_id=?',('one',added['id'])).fetchone()[0]=='native-original'
            assert c.execute('SELECT count(*) FROM discovery_candidates').fetchone()[0]==0
        passed('A native Windows notification is durably stabilized, registered and indexed by the running subscription, then appears through authenticated phone sync without a manual scan')
        # Model output and index values are real; this checks ranking/mapping,
        # not semantic-quality accuracy of these generated solid-colour images.
        query=call(cfg,'text',dict(text='a blue photograph'))['embedding'];visible=Catalog(cfg).photos();scores=[]
        for p in visible:
            blob=vector(p);values=struct.unpack('<'+'f'*(len(blob)//4),blob);score=math.fsum(a*b for a,b in zip(values,query))/(math.sqrt(math.fsum(a*a for a in values))*math.sqrt(math.fsum(a*a for a in query)));scores.append((score,p['library'],p['id'],p['uuid']))
        expected=[identity for _,_,_,identity in sorted(scores,key=lambda row:(-row[0],row[1],row[2]))]
        owner=desktop.json('GET','/api/fusion/desktop/')['user']
        for api,uid in [(desktop,owner['id']),(phone,user['id'])]:api.json('PATCH',f'/api/user/{uid}/',json=dict(semantic_search_topk=100))
        a=desktop.json('GET','/api/photos/searchlist/',params=dict(search='a blue photograph'));b=phone.json('GET','/api/photos/searchlist/',params=dict(search='a blue photograph'))
        actual_desktop=[p['id'] for p in a['results']];actual_phone=[p['id'] for p in b['results']]
        assert actual_desktop==actual_phone==expected,dict(
            expected=expected,desktop=actual_desktop,phone=actual_phone,
            desktop_status=a.get('semantic_status'),phone_status=b.get('semantic_status'),
            scores=sorted(scores,key=lambda row:(-row[0],row[1],row[2])))
        other=Catalog(cfg).photos({'libraries':'["two"]'});assert not {p['uuid'] for p in other}&set(expected)
        passed('Desktop and phone semantic results match an independent cosine calculation over the same actual native vectors, with unauthorized-library IDs excluded')
        report=dict(passed=True,checks=checks,nativeBinary=str(binary),nativeBinarySha256=sha(binary),actualNativeDecoder=True,actualOnnx=True,actualFrozenHttp=True,actualProcessExitAfterInference=1,actualNativeAndHttpRestart=True,dimensions=512,visionKey=key,nativeWindowIpc=False,physicalPhone=False,personalWrites=False,semanticQualityBenchmark=False,work=str(work),scope=__doc__)
        (W/'native-semantic-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8');print('COMPLETE',len(checks),'real semantic/native/HTTP checks',flush=True)
    finally:
        if app is not None:smoke.clean_up(app)
        stop_native();log.close()

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--binary',type=Path);parser.add_argument('--child-manifest',type=Path);args=parser.parse_args()
    if args.child_manifest:
        real=semantic.image_analysis
        def die_after_real(config,data):
            real(config,data);os._exit(73)
        semantic.image_analysis=die_after_real;analysis._step(Catalog(read(args.child_manifest)));raise AssertionError('real child did not die')
    assert args.binary;main(args.binary.resolve())
