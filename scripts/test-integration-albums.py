"""Real service, interrupted responses and native collection transactions."""
from pathlib import Path
import concurrent.futures
import hashlib
import importlib.util
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
import secrets
import socket
import sys
import threading
import time
import uuid

import requests

ROOT=Path(__file__).resolve().parent.parent
WORK=ROOT/'work/integration-phase7';WORK.mkdir(exist_ok=True)
sys.path.insert(0,str(ROOT/'mobile-client/apps/backend/scripts'));import smoke_standalone as smoke
sys.path.insert(0,str(ROOT/'deployment/librephotos'));from fusion_catalog import Catalog
spec=importlib.util.spec_from_file_location('album_fixture',ROOT/'scripts/test-desktop-host.py')
fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)


def main():
    work=WORK/('albums-'+uuid.uuid4().hex[:8]);lay=smoke.Layout(work);lay.create()
    cfg=dict(secret=secrets.token_hex(32),statePath=str(work/'bridge.sqlite3'),currentLibrary='one',enabled=True,host='127.0.0.1',cachePath=str(work/'thumbs'),libraries=[])
    for lib in ('one','two'):
        originals=lay.library/lib/'originals';originals.mkdir(parents=True)
        upload=lay.library/lib/'phone/originals';upload.mkdir(parents=True)
        db=work/(lib+'.db');fixture.database(db,originals,upload)
        cfg['libraries'].append(dict(id=lib,name=lib,database=str(db),uploadPath=str(upload),uploadView=str(upload.parent)))
    cfg.update(ownerScan=str(lay.library/'one'),ownerUpload=cfg['libraries'][0]['uploadPath'])
    manifest=work/'host-private.json';manifest.write_text(json.dumps(cfg))
    web,*ports=smoke.free_ports(1+len(smoke.SERVICES))
    env=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)))
    env.update(DJANGO_SETTINGS_MODULE='fusion_settings',PHOTO_FUSION_HOST_CONFIG=str(manifest),ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
    app=smoke.App([str(ROOT/'src-tauri/resources/librephotos/librephotos.exe')],lay,env)
    desktop=smoke.Api(f'http://127.0.0.1:{web}');desktop.session.headers['X-Photo-Fusion-Desktop']=cfg['secret']
    phone=smoke.Api(desktop.base_url);cat=Catalog(cfg);checks=[]
    originals={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in lay.library.rglob('*') if p.is_file()}
    def passed(text):checks.append(text);print('PASS '+text,flush=True)
    def native(wire):
        lib,local=cat.local_id('album',wire)
        with cat.db(lib) as c:
            row=c.execute('SELECT * FROM acollections WHERE id=?',(local,)).fetchone()
            return lib,local,dict(row) if row else None
    def fresh_login():phone.authenticate(phone.json('POST','/api/auth/token/obtain/',json=account)['access'])
    def post(data):return phone.request('POST','/api/albums/user/edit/',json=data)
    try:
        app.start(web);smoke.wait_ready(app,desktop);desktop.json('GET','/api/fusion/desktop/')
        account=dict(username='album_fixture',password=secrets.token_urlsafe(20),libraries=['one'],uploadLibrary='one',enabled=True,permissions=dict(upload=True,edit=True,delete=True))
        desktop.json('POST','/api/fusion/accounts/',json=account);fresh_login()
        baseline={p['uuid'] for p in cat.photos()};a,b=cat.photos()[:2];key='album-'+uuid.uuid4().hex
        payload=dict(title='Lost response',photos=[a['uuid']],fusion_operation_id=key)
        # A one-shot fault proxy forwards the actual request, waits for the
        # real upstream commit, then discards its whole response. Closing the
        # phone socket before ASGI read the request would test cancellation,
        # not a lost committed result.
        upstream=[]
        class LostResponse(BaseHTTPRequestHandler):
            def do_POST(self):
                data=self.rfile.read(int(self.headers['Content-Length']))
                response=requests.post(phone.base_url+self.path,data=data,headers={'Authorization':self.headers['Authorization'],'Content-Type':'application/json'},timeout=30)
                upstream.append(response.status_code)
                self.connection.shutdown(socket.SHUT_RDWR);self.connection.close()
            def log_message(self,*args):pass
        with HTTPServer(('127.0.0.1',0),LostResponse) as proxy:
            thread=threading.Thread(target=proxy.handle_request,daemon=True);thread.start()
            lost=False
            try:requests.post(f'http://127.0.0.1:{proxy.server_port}/api/albums/user/edit/',json=payload,headers=dict(phone.session.headers),timeout=35)
            except requests.exceptions.ConnectionError:lost=True
            thread.join(35)
            assert lost and upstream==[200],'The actual committed response was not discarded'
        receipt=None
        for _ in range(80):
            with cat.db('one') as c:receipt=c.execute('SELECT * FROM fusion_operation_receipts WHERE operation_id=?',(key,)).fetchone()
            if receipt:break
            time.sleep(.1)
        assert receipt is not None,'Interrupted request never committed a receipt'
        result=post(payload);assert result.status_code==200
        wire=result.json()['id'];lib,local,row=native(wire);assert local==receipt['local_id'] and row['name']=='Lost response'
        with cat.db('one') as c:assert c.execute('SELECT COUNT(*) FROM acollections WHERE name=?',('Lost response',)).fetchone()[0]==1
        stamp=cat.revision_stamp();assert post(payload).json()['id']==wire and cat.revision_stamp()==stamp
        passed('A response lost on a real socket retries to exactly one native collection without a revision bump')

        collision=post(dict(payload,title='Different body'));assert collision.status_code==400 and native(wire)[2]['name']=='Lost response'
        passed('Reusing an operation identity for different content is rejected without changing the collection')

        concurrent_payload=dict(title='Concurrent create',photos=[],fusion_operation_id='album-'+uuid.uuid4().hex)
        def create_race(_):
            r=requests.post(phone.base_url+'/api/albums/user/edit/',headers=dict(phone.session.headers),json=concurrent_payload,timeout=30)
            assert r.status_code==200;return r.json()['id']
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:ids=list(pool.map(create_race,range(2)))
        assert ids[0]==ids[1]
        passed('Concurrent duplicate HTTP creates share one committed native receipt')

        account.update(libraries=['one','two'],uploadLibrary='two');desktop.json('POST','/api/fusion/accounts/',json=account);fresh_login()
        assert post(payload).json()['id']==wire and native(wire)[0]=='one'
        account.update(libraries=['two']);desktop.json('POST','/api/fusion/accounts/',json=account);fresh_login()
        denied=post(payload);assert denied.status_code==403 and 'conflicts' not in denied.json()
        account.update(libraries=['one'],uploadLibrary='one');desktop.json('POST','/api/fusion/accounts/',json=account);fresh_login()
        with cat.db('two') as c:assert c.execute('SELECT COUNT(*) FROM acollections WHERE name=?',('Lost response',)).fetchone()[0]==0
        passed('Changing the upload target cannot duplicate an old create; revoked library access cannot read its receipt')

        with cat.db('one',True) as c:c.execute('UPDATE acollections SET name=? WHERE id=?',('Desktop name',local))
        path=f'/api/albums/user/{wire}/'
        bad=phone.request('PATCH',path,json=dict(title='Phone name',fusion_preconditions={'title':'Lost response'}))
        assert bad.status_code==409 and bad.json()['conflicts']==[dict(album_id=wire,field='title',base='Lost response',current='Desktop name',requested='Phone name')]
        assert native(wire)[2]['name']=='Desktop name'
        assert phone.request('PATCH',path,json=dict(title='Phone name',fusion_preconditions={'title':'Desktop name'})).status_code==200
        stamp=cat.revision_stamp();assert phone.request('PATCH',path,json=dict(title='Phone name',fusion_preconditions={'title':'Desktop name'})).status_code==200 and cat.revision_stamp()==stamp
        passed('Album names use actual native field preconditions; a rebased choice and lost-success retry are idempotent')

        # Older callers include an incidental stale title when adding photos.
        membership=phone.request('PATCH',f'/api/albums/user/edit/{wire}/',json=dict(title='Old cached title',photos=[b['uuid']]))
        assert membership.status_code==200 and native(wire)[2]['name']=='Phone name'
        assert {p['uuid'] for p in next(x for x in cat.albums() if x['id']==wire)['items']}=={a['uuid'],b['uuid']}
        stamp=cat.revision_stamp();assert phone.request('PATCH',f'/api/albums/user/edit/{wire}/',json=dict(photos=[b['uuid']])).status_code==200 and cat.revision_stamp()==stamp
        passed('Adding photos through both old and title-free APIs preserves a concurrent desktop rename')

        other=cat.photos({'libraries':'["two"]'})[0]
        bad=phone.request('PATCH',path,json=dict(title='Must roll back',fusion_preconditions={'title':'Phone name'},photos=[other['uuid']]))
        assert bad.status_code==403 and native(wire)[2]['name']=='Phone name'
        passed('Unauthorized membership is rejected before any combined title or photo changes')

        def rename_race(name):return requests.patch(phone.base_url+path,headers=dict(phone.session.headers),json=dict(title=name,fusion_preconditions={'title':'Phone name'}),timeout=30).status_code
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:statuses=sorted(pool.map(rename_race,['Race A','Race B']))
        assert statuses==[200,409]
        passed('Concurrent same-base album renames serialize under the native write lock')

        assert phone.request('DELETE',path).status_code==204
        assert phone.request('DELETE',path).status_code==204 and native(wire)[2] is None
        assert post(payload).status_code==403 and native(wire)[2] is None
        assert {p['uuid'] for p in cat.photos()}==baseline
        passed('Deleting a collection is repeatable, retains its photos, and a stale create cannot resurrect it')

        retained=dict(title='Receipt after photo removal',photos=[b['uuid']],fusion_operation_id='album-'+uuid.uuid4().hex)
        retained_wire=post(retained).json()['id']
        with cat.db('one',True) as c:c.execute('DELETE FROM afiles WHERE id=?',(b['id'],))
        assert post(retained).json()['id']==retained_wire
        assert next(x for x in cat.albums() if x['id']==retained_wire)['items']==[]
        passed('A committed create receipt remains valid after its original photo is removed from the native catalog')

        target=ids[0];account['permissions']['edit']=False;desktop.json('POST','/api/fusion/accounts/',json=account);fresh_login()
        assert phone.request('PATCH',f'/api/albums/user/{target}/',json=dict(title='Denied')).status_code==403
        for name,digest in originals.items():assert Path(name).is_file() and hashlib.sha256(Path(name).read_bytes()).hexdigest()==digest
        passed('Edit authorization and every original file remain intact throughout the actual service checks')
        (WORK/'album-service-report.json').write_text(json.dumps(dict(passed=True,checks=checks,scope='Actual official standalone, generated PF SQLite catalogs, real concurrent HTTP and discarded socket response; no personal library writes and no device claim.'),indent=2),encoding='utf-8')
        print('ALBUM SERVICE CHECKS COMPLETE',flush=True)
    finally:smoke.clean_up(app)


if __name__=='__main__':main()
