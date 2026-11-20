"""Real standalone HTTP, native tag transactions and durable response replay."""
from pathlib import Path
import concurrent.futures, hashlib, importlib.util, json, os, secrets, socket, sys, threading, uuid
from http.server import BaseHTTPRequestHandler, HTTPServer
import requests

ROOT=Path(__file__).resolve().parents[1];WORK=ROOT/'work/phase5/integration-tags';WORK.mkdir(parents=True,exist_ok=True)
sys.path.insert(0,str(ROOT/'mobile-client/apps/backend/scripts'));import smoke_standalone as smoke
sys.path.insert(0,str(ROOT/'deployment/librephotos'));from fusion_catalog import Catalog
spec=importlib.util.spec_from_file_location('tag_http_fixture',ROOT/'scripts/test-desktop-host.py');fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)

def main():
    work=WORK/('http-'+uuid.uuid4().hex[:8]);lay=smoke.Layout(work);lay.create()
    cfg=dict(secret=secrets.token_hex(32),statePath=str(work/'host.db'),currentLibrary='one',enabled=True,host='127.0.0.1',cachePath=str(work/'cache'),libraries=[])
    for lib in ('one','two'):
        root=lay.library/lib;originals=root/'originals';originals.mkdir(parents=True);upload=root/'upload';upload.mkdir();database=work/(lib+'.db');fixture.database(database,originals,upload)
        cfg['libraries'].append(dict(id=lib,name=lib,database=str(database),uploadPath=str(upload),uploadView=str(root)))
    cfg.update(ownerScan=str(lay.library/'one'),ownerUpload=cfg['libraries'][0]['uploadPath']);manifest=work/'host-private.json';manifest.write_text(json.dumps(cfg))
    web,*ports=smoke.free_ports(1+len(smoke.SERVICES));env=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)))
    env.update(DJANGO_SETTINGS_MODULE='fusion_settings',PHOTO_FUSION_HOST_CONFIG=str(manifest),ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
    app=smoke.App([str(ROOT/'src-tauri/resources/librephotos/librephotos.exe')],lay,env);desktop=smoke.Api(f'http://127.0.0.1:{web}');desktop.session.headers['X-Photo-Fusion-Desktop']=cfg['secret'];phone=smoke.Api(desktop.base_url);cat=Catalog(cfg);checks=[]
    originals={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in lay.library.rglob('*') if p.is_file()}
    def passed(name):checks.append(name);print('PASS '+name,flush=True)
    def login():phone.authenticate(phone.json('POST','/api/auth/token/obtain/',json=account)['access'])
    def source(photo):return phone.json('GET',f"/api/photo-tags/{photo['uuid']}/")
    def body(photo,tags):
        value=source(photo);return dict(operation_id='tags-'+uuid.uuid4().hex,photo_id=photo['uuid'],incarnation=value['incarnation'],base_revision=value['revision'],base=value['tags'],tags=tags)
    def post(value):return phone.request('POST','/api/photo-tags/',json=value)
    try:
        app.start(web);smoke.wait_ready(app,desktop);desktop.json('GET','/api/fusion/desktop/')
        account=dict(username='tag_fixture',password=secrets.token_urlsafe(20),libraries=['one'],uploadLibrary='one',enabled=True,permissions=dict(upload=True,edit=True,delete=True));desktop.json('POST','/api/fusion/accounts/',json=account);login()
        photo=next(p for p in cat.photos() if p['library']=='one' and p['id']==2);other=next(p for p in cat.photos(dict(libraries='["two"]')) if p['library']=='two' and p['id']==2)
        path=f"/api/photo-tags/{photo['uuid']}/"
        assert requests.get(phone.base_url+path,timeout=30).status_code in (401,403)
        assert phone.request('GET',f"/api/photo-tags/{other['uuid']}/").status_code==403
        assert source(photo)['tags']==[];passed('HTTP tag reads require authentication and respect native library grants')
        request=body(photo,[dict(name='HTTP 手机标签')]);upstream=[]
        class LostResponse(BaseHTTPRequestHandler):
            def do_POST(self):
                response=requests.post(phone.base_url+self.path,data=self.rfile.read(int(self.headers['Content-Length'])),headers={'Authorization':self.headers['Authorization'],'Content-Type':'application/json'},timeout=30);upstream.append(response.status_code);self.connection.shutdown(socket.SHUT_RDWR);self.connection.close()
            def log_message(self,*args):pass
        with HTTPServer(('127.0.0.1',0),LostResponse) as proxy:
            thread=threading.Thread(target=proxy.handle_request,daemon=True);thread.start();lost=False
            try:requests.post(f'http://127.0.0.1:{proxy.server_port}/api/photo-tags/',json=request,headers=dict(phone.session.headers),timeout=35)
            except requests.exceptions.ConnectionError:lost=True
            thread.join(35);assert lost and upstream==[200]
        receipt=post(request).json();assert receipt['tags'][0]['name']=='HTTP 手机标签'
        with cat.db('one') as c:assert c.execute('SELECT COUNT(*) FROM fusion_photo_tag_receipts WHERE operation_id=?',(request['operation_id'],)).fetchone()[0]==1
        passed('A committed response discarded on a real socket retries to one native receipt and membership')
        with cat.db('one',True) as c:c.execute('DELETE FROM afile_tags WHERE file_id=?',(photo['id'],))
        assert post(request).json()==receipt and source(photo)['tags']==[]
        passed('Replayed success does not overwrite later desktop tag changes')
        stale=body(photo,[dict(name='Must not create')])
        with cat.db('one',True) as c:
            tag=c.execute('SELECT id FROM atags ORDER BY id LIMIT 1').fetchone()[0];c.execute('INSERT INTO afile_tags VALUES (?,?)',(photo['id'],tag))
        conflict=post(stale);assert conflict.status_code==409 and conflict.json()['context']['current']['tags'] and conflict.json()['context']['requested']==stale['tags']
        with cat.db('one') as c:assert not c.execute("SELECT 1 FROM atags WHERE name='Must not create'").fetchone()
        passed('Actual HTTP conflict preserves both versions and creates no unconfirmed tag')
        with cat.db('one',True) as c:c.executemany('INSERT INTO atags(name) VALUES (?)',[(f'HTTP page {i:03}',) for i in range(105)])
        page=phone.json('GET',path+'choices/?q=HTTP%20page');last=phone.json('GET',path+f"choices/?q=HTTP%20page&cursor={page['next_cursor']}")
        assert len(page['results'])==100 and len(last['results'])==5 and last['next_cursor'] is None
        assert phone.request('GET',path+'choices/?cursor=-1').status_code==400
        passed('Actual choices paginate across 100 rows and reject invalid cursors')
        race=body(photo,[dict(name='Concurrent one')])
        def send(_):
            response=requests.post(phone.base_url+'/api/photo-tags/',json=race,headers=dict(phone.session.headers),timeout=30);assert response.status_code==200;return response.json()
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:results=list(pool.map(send,range(2)))
        assert results[0]==results[1];passed('Concurrent duplicate requests serialize to the same native tag result')
        smoke.clean_up(app);app=smoke.App([str(ROOT/'src-tauri/resources/librephotos/librephotos.exe')],lay,env);app.start(web);smoke.wait_ready(app,desktop)
        assert post(race).json()==results[0];passed('Service restart retains the operation route, receipt and native tag selection')
        account['permissions']['edit']=False;desktop.json('POST','/api/fusion/accounts/',json=account);login();denied=body(photo,[dict(name='Denied')]);assert post(denied).status_code==403 and source(photo)['tags']==results[0]['tags']
        passed('Read-only accounts can read tags but cannot apply tag edits')
        for path,digest in originals.items():assert hashlib.sha256(Path(path).read_bytes()).hexdigest()==digest
        passed('Every generated original file retains its exact bytes')
        (WORK/'tag-service-report.json').write_text(json.dumps(dict(passed=True,checks=checks,scope='Actual standalone HTTP/native SQLite, socket fault and service restart; generated fixture only, no device/UI claim'),ensure_ascii=False,indent=2),encoding='utf-8')
    finally:smoke.clean_up(app)

if __name__=='__main__':main()
