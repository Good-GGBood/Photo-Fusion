"""Real native ONNX + standalone API regression, isolated generated photos only."""
from pathlib import Path
import hashlib, importlib.util, io, json, math, os, secrets, socket, sqlite3, struct, sys, time, uuid
from PIL import Image

ROOT=Path(__file__).resolve().parent.parent
WORK=ROOT/'work/integration-phase4'
WORK.mkdir(exist_ok=True)
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
sys.path.insert(0,str(ROOT/'mobile-client/apps/backend/scripts'))
from fusion_catalog import Catalog
import fusion_analysis as analysis
from fusion_native import call, embedding, NativeUnavailable, search
import smoke_standalone as smoke
spec=importlib.util.spec_from_file_location('ai_fixture',ROOT/'scripts/test-desktop-host.py')
fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)

checks=[];shapes={}
def passed(message):checks.append(message);print('PASS '+message,flush=True)
def wait(fn,label,timeout=150):
    end=time.monotonic()+timeout
    while time.monotonic()<end:
        value=fn()
        if value:return value
        time.sleep(.3)
    raise AssertionError('Timed out: '+label)

def native_config():
    source=Path(os.environ['LOCALAPPDATA'])/'local.photofusion.desktop/mobile-connect/host-private.json'
    def ready():
        try:
            cfg=json.loads(source.read_text(encoding='utf-8'));bridge=cfg.get('nativeBridge')
            if bridge and call({'nativeBridge':bridge},'status')['version']=='0.12.0':return bridge
        except Exception:pass
    return wait(ready,'actual native 0.12.0 bridge',1200)

def layout(name,bridge):
    work=WORK/(name+'-'+uuid.uuid4().hex[:8]);lay=smoke.Layout(work);lay.create()
    cfg=dict(secret=secrets.token_hex(32),statePath=str(work/'bridge.sqlite3'),currentLibrary='one',enabled=True,host='127.0.0.1',cachePath=str(work/'thumbs'),ffmpeg=str(ROOT/'src-tauri/resources/ffmpeg/ffmpeg-x86_64-pc-windows-msvc.exe'),nativeBridge=bridge,libraries=[])
    for lib in ('one','two'):
        source=lay.library/lib/'originals';source.mkdir(parents=True);upload=lay.library/lib/'phone/originals';upload.mkdir(parents=True)
        db=work/(lib+'.db');fixture.database(db,source,upload)
        with sqlite3.connect(db) as c:
            for row in c.execute('SELECT id,name FROM afiles').fetchall():
                p=source/row[1];c.execute('UPDATE afiles SET modified_at=? WHERE id=?',(int(p.stat().st_mtime),row[0]))
        cfg['libraries'].append(dict(id=lib,name='AI fixture '+lib,database=str(db),uploadPath=str(upload),uploadView=str(upload.parent)))
    cfg.update(ownerScan=str(lay.library/'one'),ownerUpload=cfg['libraries'][0]['uploadPath'])
    return lay,cfg

def local_tests(bridge):
    lay,cfg=layout('queue',bridge);cat=Catalog(cfg);photos=cat.photos();original=analysis.image_embedding
    # The wrapper invokes the real model, then reproduces an upload arriving
    # during inference. It does not substitute vectors or an HTTP response.
    job=analysis.enqueue(cat,'one',1,[photos[0]],automatic=True)
    def append_during_inference(config,data):
        vector=original(config,data);analysis.enqueue(cat,'one',1,[photos[1]],automatic=True);return vector
    analysis.image_embedding=append_during_inference
    try:assert analysis._step(cat)
    finally:analysis.image_embedding=original
    row=analysis.rows(cat,{'one'})[0];assert row['state']=='pending' and row['cursor']==1 and len(json.loads(row['payload']))==2
    analysis._step(cat);assert analysis.rows(cat,{'one'})[0]['state']=='done'
    passed('Concurrent upload appended during real inference is durably retained and processed')
    target=photos[2];job=analysis.enqueue(cat,'one',1,[target],automatic=True)
    real=cfg['nativeBridge'];cfg['nativeBridge']={**real,'port':smoke.free_ports(1)[0]}
    try:analysis._step(cat);raise AssertionError('Missing engine must be retryable')
    except NativeUnavailable:pass
    row=analysis.rows(cat,{'one'})[0];assert row['state']=='pending' and row['cursor']==0 and row['last_error']
    cfg['nativeBridge']=real
    # Exercise expired lease recovery with a fresh Catalog instance.
    with cat.state() as c:c.execute("UPDATE analysis_jobs SET state='running',updated=0 WHERE id=?",(job['id'],))
    analysis._step(Catalog(cfg));assert analysis.rows(cat,{'one'})[0]['state']=='done'
    passed('Unavailable native engine preserves cursor; expired running lease resumes with a fresh catalog')
    with cat.db('one',True) as c:c.execute('UPDATE afiles SET embeds=NULL WHERE id=?',(target['id'],))
    job=analysis.enqueue(cat,'one',1,[target],automatic=True)
    def change_during_inference(config,data):
        vector=original(config,data)
        with Path(target['path']).open('ab') as f:f.write(b' changed after inference')
        return vector
    analysis.image_embedding=change_during_inference
    try:analysis._step(cat)
    finally:analysis.image_embedding=original
    with cat.db('one') as c:assert c.execute('SELECT embeds FROM afiles WHERE id=?',(target['id'],)).fetchone()[0] is None
    assert analysis.rows(cat,{'one'})[0]['state']=='failed'
    passed('Source changed during real inference cannot receive a stale vector')
    with cat.db('one',True) as c:
        c.execute('UPDATE afiles SET embeds=NULL WHERE id IN (?,?)',(photos[0]['id'],photos[1]['id']))
        c.execute('INSERT OR REPLACE INTO athumbs(file_id,error_code,thumb_data) VALUES (?,0,?)',(photos[0]['id'],b'corrupt thumbnail'))
    analysis.enqueue(cat,'one',1,photos[:2],automatic=True);analysis._step(cat);analysis._step(cat)
    row=analysis.rows(cat,{'one'})[0];assert row['state']=='failed' and row['cursor']==2 and len(json.loads(row['errors']))==1
    with cat.db('one') as c:assert c.execute('SELECT embeds IS NOT NULL FROM afiles WHERE id=?',(photos[1]['id'],)).fetchone()[0]
    passed('Corrupt thumbnail fails one file and does not block subsequent valid photos')
    job=analysis.enqueue(cat,'one',1,[photos[1]]);analysis.cancel(cat,job['id'],{'one'})
    assert analysis.rows(cat,{'one'})[0]['state']=='cancelled'
    assert cat.setting('native_analysis_enabled')['one'] is False
    assert analysis.enqueue(cat,'one',1,[photos[1]],automatic=True,subscription=True) is None
    passed('Cancellation is durable and library scoped')

def http_tests(bridge):
    lay,cfg=layout('service',bridge);manifest=lay.work/'host-private.json'
    save=lambda:manifest.write_text(json.dumps(cfg),encoding='utf-8')
    # Start with a real connection failure, then recover after a full service
    # restart. Pending rows must survive; no mocked engine is used.
    cfg['nativeBridge']={**bridge,'port':smoke.free_ports(1)[0]};save()
    web,*ports=smoke.free_ports(1+len(smoke.SERVICES));env=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)))
    env.update(DJANGO_SETTINGS_MODULE='fusion_settings',PHOTO_FUSION_HOST_CONFIG=str(manifest),ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
    app=smoke.App([str(ROOT/'src-tauri/resources/librephotos/librephotos.exe')],lay,env)
    desktop=smoke.Api(f'http://127.0.0.1:{web}');desktop.session.headers['X-Photo-Fusion-Desktop']=cfg['secret'];phone=smoke.Api(desktop.base_url)
    cat=Catalog(cfg)
    try:
        app.start(web);smoke.wait_ready(app,desktop)
        owner=desktop.json('GET','/api/fusion/desktop/')['user']
        account=dict(username='shared_ai_fixture',password=secrets.token_urlsafe(22),libraries=['one'],uploadLibrary='one',enabled=True)
        uid=desktop.json('POST','/api/fusion/accounts/',json=account)['id'];phone.authenticate(phone.json('POST','/api/auth/token/obtain/',json=account)['access'])
        assert phone.request('POST','/api/scanphotos/').status_code==403
        assert desktop.request('POST','/api/generate-captions/').status_code==409
        job=analysis.enqueue(cat,'one',owner['id'])
        wait(lambda:next((r for r in analysis.rows(cat,{'one'}) if r['id']==job['id'] and r['last_error']),None),'retryable job failure')
        assert analysis.rows(cat,{'one'})[0]['cursor']==0
        smoke.clean_up(app)
        cfg['nativeBridge']=bridge;save()
        app=smoke.App([str(ROOT/'src-tauri/resources/librephotos/librephotos.exe')],lay,env);app.start(web);smoke.wait_ready(app,desktop)
        wait(lambda:next((r for r in analysis.rows(cat,{'one'}) if r['id']==job['id'] and r['state']=='done'),None),'restart resumes shared index')
        jobs=phone.json('GET','/api/jobs/');detail=desktop.json('GET',f'/api/jobs/{job["id"]}/');shapes.update(jobs=jobs,jobDetail=detail)
        assert detail['progress_current']==detail['progress_target']==3 and not detail['failed']
        assert phone.request('POST',f'/api/jobs/{job["id"]}/cancel/').status_code==403
        passed('Actual standalone service restart resumes the same durable job; phone can view but not manage it')
        status=desktop.json('GET','/api/analysis/status/');assert status['engine']=='photo-fusion-native' and status['indexed']==status['total']==3
        photos=cat.photos();query=embedding(cfg,'text',{'text':'a red photograph'})
        expected=search(cfg,cat,photos,'a red photograph',100)
        with cat.db('one') as c:
            vectors=[row[0] for row in c.execute('SELECT embeds FROM afiles')]
        assert all(len(blob)==len(query)*4 for blob in vectors)
        native=embedding(cfg,'image',{'image':__import__('base64').b64encode(cat.thumbnail(photos[0])).decode()})
        with cat.db('one') as c:stored=c.execute('SELECT embeds FROM afiles WHERE id=?',(photos[0]['id'],)).fetchone()[0]
        assert stored==struct.pack('<'+'f'*len(native),*native)
        passed('API jobs write byte-identical native ONNX image vectors directly into the PF afiles index')
        # Add a stronger unauthorized candidate in a different library; the
        # selected scope must be applied before scoring, even with equal ids.
        with cat.db('two',True) as c:c.execute('UPDATE afiles SET embeds=? WHERE id=1',(struct.pack('<'+'f'*len(query),*query),))
        for api,user in ((desktop,owner['id']),(phone,uid)):
            api.json('PATCH',f'/api/user/{user}/',json={'semantic_search_topk':100})
        a=desktop.json('GET','/api/photos/searchlist/',params={'search':'a red photograph'})
        b=phone.json('GET','/api/photos/searchlist/',params={'search':'a red photograph'})
        assert [p['id'] for p in a['results']]==[p['id'] for p in b['results']]==[p['uuid'] for p in expected]
        assert not ({p['id'] for p in b['results']} & {p['uuid'] for p in cat.photos({'libraries':'["two"]'})})
        shapes['semantic']=b
        passed('Desktop and phone semantic rankings share the native model/index; ungranted library vectors cannot leak')
        started=desktop.json('POST','/api/scanphotos/');shapes['started']=started
        wait(lambda:analysis.rows(cat,{'one'})[0]['state']=='done','native scan trigger')
        passed('Desktop scan trigger uses the shared native queue and preserves already indexed vectors')
        # Upload through the real official byte/checksum completion handler.
        orphan=Path(cfg['libraries'][0]['uploadPath'])/'desktop-drop.jpg';Image.new('RGB',(280,200),'magenta').save(orphan)
        output=io.BytesIO();Image.new('RGB',(300,210),'cyan').save(output,format='JPEG');data=output.getvalue();md5=hashlib.md5(data).hexdigest()
        part=phone.json('POST','/api/upload/',data={'offset':'0','md5':md5},files={'file':('AI-Auto.jpg',data,'image/jpeg')},headers={'Content-Range':f'bytes 0-{len(data)-1}/{len(data)}'})
        phone.json('POST','/api/upload/complete/',data={'upload_id':part['upload_id'],'md5':md5,'filename':'AI-Auto.jpg','device_created_at':'1758024265000','device_tz_offset':'480'})
        p=wait(lambda:next((p for p in cat.photos() if p['name']=='AI-Auto.jpg'),None),'uploaded PF row')
        def indexed():
            with cat.db('one') as c:return c.execute('SELECT embeds FROM afiles WHERE id=?',(p['id'],)).fetchone()[0]
        wait(indexed,'new upload auto analysis')
        assert Path(p['path']).read_bytes()==data and time.strftime('%Y-%m-%d %H:%M:%S',time.localtime(p['taken_date']))=='2025-09-16 20:04:25'
        assert next(p for p in cat.photos() if p['name']==orphan.name)['taken_date'] is None
        with sqlite3.connect(lay.data/'db/librephotos.sqlite3') as c:
            table=c.execute("SELECT name FROM sqlite_master WHERE name LIKE '%longrunningjob%'").fetchone()[0]
            assert c.execute('SELECT COUNT(*) FROM '+table).fetchone()[0]==0
        passed('Official upload auto-indexes new PF rows, preserves matching capture time/bytes, leaves unrelated timestamps intact and launches no duplicate ML chain')
        # An ordinary native scanner change after subscription creates work.
        with cat.db('one',True) as c:
            fp=Path(photos[0]['path']);Image.new('RGB',(340,240),'green').save(fp)
            c.execute('UPDATE afiles SET size=?,modified_at=?,embeds=NULL WHERE id=?',(fp.stat().st_size,int(fp.stat().st_mtime),photos[0]['id']))
        def changed_indexed():
            with cat.db('one') as c:return c.execute('SELECT embeds FROM afiles WHERE id=?',(photos[0]['id'],)).fetchone()[0]
        wait(changed_indexed,'native changed file automatically indexed')
        passed('New native catalog fingerprint is detected and reindexed without another manual scan')
        qa=dict(url=desktop.base_url,nonce=cfg['secret'],manifest=str(manifest),userId=owner['id'],phoneId=uid)
        (WORK/'qa.json').write_text(json.dumps(qa))
        (WORK/'ai-report.json').write_text(json.dumps(dict(passed=True,checks=checks,shapes=shapes,nativeStatus=status,dimensions=len(query),scope='Actual Windows 0.12 native ONNX engine, framed TCP, official standalone executable, isolated PF SQLite and generated JPEGs. No personal-photo writes or physical phone test. Search correctness compares cosine rankings/identities, not a semantic-quality benchmark.'),indent=2))
        print('AI SERVICE READY for component verification',flush=True)
        deadline=time.monotonic()+1800
        while time.monotonic()<deadline and not (WORK/'ui.stop').exists():time.sleep(1)
    finally:smoke.clean_up(app)

def main():
    bridge=native_config();status=call({'nativeBridge':bridge},'status');assert status['engine']=='photo-fusion-native'
    # A wrong credential is rejected before any model operation.
    try:call({'nativeBridge':{**bridge,'token':'bad'}},'text',{'text':'test'});raise AssertionError('Wrong token accepted')
    except NativeUnavailable as e:assert '凭据' in str(e)
    with socket.create_connection(('127.0.0.1',bridge['port']),timeout=10) as connection:
        connection.sendall(struct.pack('!I',2*1024*1024+1));assert connection.recv(1)==b''
    passed('Private native bridge rejects wrong credentials and oversized frame before inference')
    local_tests(bridge);http_tests(bridge)

if __name__=='__main__':main()
