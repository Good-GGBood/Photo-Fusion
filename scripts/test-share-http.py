"""Real isolated Windows service, native SQLite, cookies and FFmpeg sharing checks."""
from pathlib import Path
import hashlib,importlib.util,io,json,os,secrets,sqlite3,subprocess,sys,time,uuid
from PIL import Image
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
spec=importlib.util.spec_from_file_location('fixture',ROOT/'scripts/test-desktop-host.py')
fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
from fusion_catalog import Catalog
smoke=fixture.smoke

def main(keep=False):
    work=ROOT/'work/integration-phase14'/('http-'+uuid.uuid4().hex[:8]);layout=smoke.Layout(work);layout.create()
    reports=Path(os.environ.get('FUSION_SHARE_REPORT_DIR',str(ROOT/'work/integration-phase14')));reports.mkdir(parents=True,exist_ok=True)
    cfg=dict(secret=secrets.token_hex(32),statePath=str(work/'bridge.db'),currentLibrary='one',enabled=True,host='127.0.0.1',cachePath=str(work/'cache'),ffmpeg=str(ROOT/'src-tauri/resources/ffmpeg/ffmpeg-x86_64-pc-windows-msvc.exe'),libraries=[])
    for lib in ('one','two'):
        source=layout.library/lib/'originals';upload=layout.library/lib/'phone/originals';source.mkdir(parents=True);upload.mkdir(parents=True)
        db=work/(lib+'.db');fixture.database(db,source,upload)
        for file in source.glob('*.jpg'):os.utime(file,(1700000000,1700000000))
        cfg['libraries'].append(dict(id=lib,name=lib,database=str(db),uploadPath=str(upload),uploadView=str(upload.parent)))
    source=Path(cfg['libraries'][0]['uploadPath']).parents[1]/'originals'
    video=source/'generated-private-title.mp4'
    command=[cfg['ffmpeg'],'-v','error','-f','lavfi','-i','color=c=blue:s=320x240:r=12:d=1','-c:v','libx264','-pix_fmt','yuv420p','-metadata','title=PRIVATE TITLE','-metadata','comment=PRIVATE COMMENT','-metadata','location=+22.1234+108.5678/','-metadata','creation_time=2001-01-01T12:00:00Z','-y',str(video)]
    subprocess.run(command,check=True,capture_output=True,timeout=30,creationflags=0x08000000)
    paired=source/'generated-paired.MOV';paired.write_bytes(video.read_bytes())
    live=source/'generated-live.jpg';exif=Image.Exif();exif[0x0131]='PRIVATE CAMERA SOFTWARE';exif[0x9003]='2001:01:01 12:00:00';Image.new('RGB',(320,240),'red').save(live,exif=exif)
    embedded=source/'generated-embedded.jpg';embedded.write_bytes(live.read_bytes()+video.read_bytes()+b'PRIVATE_SEF_TRAILER');offset=live.stat().st_size
    wrapper=os.environ.get('FUSION_TEST_FFMPEG_WRAPPER')
    if wrapper:
        # The isolated test wrapper rejects an input containing this sentinel;
        # successful motion preview later proves the extracted input was bounded.
        rejected=subprocess.run([wrapper,'-i',str(embedded)],capture_output=True,timeout=15,creationflags=0x08000000)
        assert rejected.returncode==77,rejected.returncode
        cfg['ffmpeg']=wrapper
    with sqlite3.connect(cfg['libraries'][0]['database']) as c:
        c.execute('ALTER TABLE afiles ADD COLUMN motion_photo_length INTEGER')
        c.execute('ALTER TABLE afiles ADD COLUMN motion_photo_detector_version INTEGER')
        c.execute('ALTER TABLE afiles ADD COLUMN motion_photo_source_sha256 TEXT')
        for id,path,type_,partner,motion in [(10,video,2,None,None),(11,live,1,12,None),(12,paired,2,None,None),(13,embedded,1,None,offset)]:
            os.utime(path,(1700000000,1700000000))
            c.execute('INSERT INTO afiles(id,folder_id,name,size,file_type,created_at,modified_at,taken_date,width,height,live_photo_video_id,motion_photo_offset,comments,gps_latitude,gps_longitude,e_make,e_model) VALUES(?,1,?,?,?,1700000000,1700000000,1700000000,320,240,?,?,?,22.1234,108.5678,?,?)',(id,path.name,path.stat().st_size,type_,partner,motion,'PRIVATE CAPTION','PRIVATE MAKE','PRIVATE MODEL'))
        c.execute('UPDATE afiles SET motion_photo_length=?,motion_photo_detector_version=2,motion_photo_source_sha256=? WHERE id=13',(video.stat().st_size,hashlib.sha256(embedded.read_bytes()).hexdigest()))
        c.execute("UPDATE afiles SET motion_photo_length=1,motion_photo_detector_version=2,motion_photo_source_sha256='invalid' WHERE id=11")  # paired video wins over stale embedded fields
    cfg.update(ownerScan=str(layout.library/'one'),ownerUpload=cfg['libraries'][0]['uploadPath'])
    manifest=work/'host-private.json';manifest.write_text(json.dumps(cfg),encoding='utf-8')
    web,*ports=smoke.free_ports(1+len(smoke.SERVICES));env=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)))
    env.update(DJANGO_SETTINGS_MODULE='fusion_settings',PHOTO_FUSION_HOST_CONFIG=str(manifest),ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
    app=smoke.App([str(ROOT/'src-tauri/resources/librephotos/librephotos.exe')],layout,env)
    clients=[]
    def api():
        value=smoke.Api(f'http://127.0.0.1:{web}');value.session.trust_env=False;clients.append(value);return value
    desktop=api();desktop.session.headers['X-Photo-Fusion-Desktop']=cfg['secret'];guest=api();creator=api();recipient=api();other=api()
    checks=[];shapes={};accounts={}
    originals={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in layout.library.rglob('*') if p.is_file()}
    def passed(label):checks.append(label);print('PASS '+label,flush=True)
    def create(data,client=creator):
        preview=client.json('POST','/api/fusion-shares/preview/',json=data)
        return client.json('POST','/api/fusion-shares/',json=dict(data,preview_token=preview['preview_token'],operation_id='http-create-'+uuid.uuid4().hex))
    def edit(row,**data):return creator.json('PATCH','/api/fusion-shares/'+row['id']+'/',json=dict(data,revision=row['revision'],operation_id='http-edit-'+uuid.uuid4().hex))
    def endpoint(row):return '/api/public/fusion-shares/'+row['path'].split('/')[-1]+'/'
    def check_closed(client,path):
        response=client.request('GET',path);assert response.status_code==403,(response.status_code,response.text[:300]);assert response.headers.get('Cache-Control')=='no-store, private'
    try:
        app.start(web);smoke.wait_ready(app,desktop)
        for name,lib,share,client in [('share_creator','one',True,creator),('share_recipient','two',False,recipient),('share_other','two',False,other)]:
            data=dict(username=name,password=secrets.token_urlsafe(18),libraries=[lib],uploadLibrary=lib,enabled=True,permissions=dict(upload=False,edit=False,delete=False,share=share))
            user=desktop.json('POST','/api/fusion/accounts/',json=data);data['id']=user['id'];accounts[name]=data
            tokens=client.json('POST','/api/auth/token/obtain/',json=data);client.authenticate(tokens['access'])
        cat=Catalog(cfg);photos=cat.photos(cat.grant(accounts['share_creator']['id']));by_id={p['id']:p for p in photos}
        body=dict(mode='link',photos=[p['uuid'] for p in photos],title='Native Photo Fusion share')
        link=create(body);base=endpoint(link);shapes['share']=link
        assert creator.json('GET','/api/fusion-shares/capabilities/')['can_create'] and not recipient.json('GET','/api/fusion-shares/capabilities/')['can_create']
        assert recipient.request('POST','/api/fusion-shares/preview/',json=body).status_code==403
        bootstrap=guest.json('GET',base);assert not bootstrap['locked'];shapes['bootstrap']=bootstrap
        page=guest.json('GET',base+'photos/',params={'page_size':2});assert len(page['results'])==2 and page['next_cursor'];shapes['photos']=page
        following=guest.json('GET',base+'photos/',params={'page_size':2,'cursor':page['next_cursor']});assert page['results'][0]['id']!=following['results'][0]['id']
        assert guest.request('GET',base+'photos/',params={'page_size':101}).status_code==400
        html=guest.request('GET',link['path']);assert html.status_code==200 and "frame-ancestors 'none'" in html.headers['Content-Security-Policy']
        assert html.headers['Referrer-Policy']=='no-referrer'
        all_photos=guest.json('GET',base+'photos/')['results'];encoded=json.dumps(all_photos)
        assert all(p['path'] not in encoded and p['image_hash'] not in encoded for p in photos)
        assert 'PRIVATE' not in encoded and all(p['download_url'] is None and p['latitude'] is None for p in all_photos)
        image=next(p for p in all_photos if p['motion']);response=guest.request('GET',image['preview_url']);assert response.status_code==200,response.text[:200]
        with Image.open(io.BytesIO(response.content)) as opened:assert not opened.getexif()
        check_closed(guest,image['preview_url'].replace('/preview/','/download/'))
        passed('Real link gallery, strict bounded signed pages, opaque media IDs and metadata-free JPEG previews; original access defaults off')
        protected=create(dict(body,password='generated-share-password'));private=endpoint(protected);locked=guest.json('GET',private);assert locked['locked'] and locked['requires_password'];shapes['locked']=locked
        check_closed(guest,private+'photos/');assert guest.request('POST',private+'unlock/',json={'password':'wrong'}).status_code==403
        unlocked=guest.request('POST',private+'unlock/',json={'password':'generated-share-password'});assert unlocked.status_code==200 and 'HttpOnly' in unlocked.headers['Set-Cookie'] and 'SameSite=Strict' in unlocked.headers['Set-Cookie']
        private_photo=guest.json('GET',private+'photos/')['results'][0];assert guest.request('GET',private_photo['thumbnail_url']).status_code==200
        second=create(dict(body,password='different-password'));check_closed(guest,endpoint(second)+'photos/')
        protected=edit(protected,password='new-generated-password');check_closed(guest,private_photo['thumbnail_url']);check_closed(guest,private+'photos/')
        assert guest.request('POST',private+'unlock/',json={'password':'generated-share-password'}).status_code==403
        assert guest.request('POST',private+'unlock/',json={'password':'new-generated-password'}).status_code==200
        passed('Password sessions use share-specific HttpOnly cookies; another share or a password/revision change cannot reuse the old session')
        account=create(dict(body,mode='account',recipient_id=accounts['share_recipient']['id']));account_base=endpoint(account)
        check_closed(guest,account_base+'photos/');check_closed(other,account_base+'photos/')
        received=recipient.json('GET','/api/fusion-shares/',params={'tab':'with_me'});assert received['results'][0]['id']==account['id'];shapes['list']=received
        scoped=recipient.json('GET','/api/fusion-shares/'+account['id']+'/photos/');assert len(scoped['results'])==len(photos)
        assert recipient.request('GET',scoped['results'][0]['thumbnail_url']).status_code==200
        assert recipient.request('GET','/api/photos/'+photos[0]['image_hash']+'/').status_code==403
        assert recipient.request('GET','/media/photos/'+photos[0]['image_hash']).status_code==403
        assert recipient.request('POST',account_base+'unlock/',json={}).status_code==200
        recipient.session.headers.pop('Authorization');assert recipient.json('GET',account_base+'photos/')['photo_count']==len(photos)
        data=accounts['share_recipient'];desktop.json('POST','/api/fusion/accounts/',json={**data,'enabled':False});check_closed(recipient,account_base+'photos/')
        desktop.json('POST','/api/fusion/accounts/',json=data);recipient.authenticate(recipient.json('POST','/api/auth/token/obtain/',json=data)['access'])
        passed('Invited account reads only its share without a global source-library grant; unrelated account denied and disabling recipient invalidates its view cookie')
        visible=next(p for p in all_photos if not p['video'] and not p['motion']);original_photo=next(p for p in photos if not p['live_photo_video_id'] and not p['motion_photo_offset'] and p['file_type']!=2)
        selected=create(dict(mode='link',photos=[original_photo['uuid']]));selected_base=endpoint(selected);old=guest.json('GET',selected_base+'photos/')['results'][0]
        cat.set_state([original_photo],'hidden',True);check_closed(guest,old['thumbnail_url']);assert not guest.json('GET',selected_base+'photos/')['results']
        cat.set_state([original_photo],'hidden',False);assert guest.request('GET',old['thumbnail_url']).status_code==200
        cat.set_state([original_photo],'trashed',True);check_closed(guest,old['thumbnail_url']);cat.set_state([original_photo],'trashed',False)
        rotated=edit(selected,action='rotate');check_closed(guest,selected_base+'photos/');check_closed(guest,old['thumbnail_url'])
        new_base=endpoint(rotated);revoked=edit(rotated,action='revoke');check_closed(guest,new_base+'photos/');reissued=edit(revoked,action='rotate');assert reissued['path']!=rotated['path']
        passed('Native hidden/trash changes close existing media URLs; rotate/revoke/reissue never reactivate old links')
        with_download=create(dict(body,can_download=True,share_captions=True,share_location=True,share_camera_info=True,share_timestamps=True))
        allowed=guest.json('GET',endpoint(with_download)+'photos/')['results'];video_wire=next(p for p in allowed if p['video']);assert video_wire['caption']=='PRIVATE CAPTION' and video_wire['latitude']==22.1234 and video_wire['camera']=='PRIVATE MAKE PRIVATE MODEL'
        raw=guest.request('GET',video_wire['download_url'],headers={'Range':'bytes=5-39'});assert raw.status_code==206 and raw.content==video.read_bytes()[5:40]
        suffix=guest.request('GET',video_wire['download_url'],headers={'Range':'bytes=-20'});assert suffix.status_code==206 and suffix.content==video.read_bytes()[-20:]
        invalid=guest.request('GET',video_wire['download_url'],headers={'Range':'bytes=9999999999-'});assert invalid.status_code==416
        motion_wires=[p for p in allowed if p['motion']]
        assert len(motion_wires)==2
        for motion_wire in motion_wires:
            raw=guest.request('GET',motion_wire['motion_download_url']);assert raw.status_code==200 and raw.content==video.read_bytes()
            suffix=guest.request('GET',motion_wire['motion_download_url'],headers={'Range':'bytes=-20'});assert suffix.status_code==206 and suffix.content==video.read_bytes()[-20:]
        passed('Paired and bounded embedded motion downloads omit the unrelated image trailer, including suffix Range')
        saved=embedded.read_bytes();stat=embedded.stat();embedded.write_bytes(saved[:-1]+bytes([saved[-1]^1]));os.utime(embedded,ns=(stat.st_atime_ns,stat.st_mtime_ns))
        try:
            statuses=sorted(guest.request('GET',p['motion_download_url']).status_code for p in motion_wires)
            assert statuses==[200,503],statuses
        finally:embedded.write_bytes(saved);os.utime(embedded,ns=(stat.st_atime_ns,stat.st_mtime_ns))
        passed('Embedded motion download refuses changed bytes even when size and modification time were restored')
        passed('Explicit metadata/download flags expose only the opted-in fields and original downloads honor byte and suffix Range requests')
        previews=[]
        for p in [p for p in all_photos if p['video'] or p['motion']]:
            url=p['video_url'] or p['motion_url'];status_url=url.rsplit('/',2)[0]+'/status/?kind='+('video' if p['video'] else 'motion')
            deadline=time.monotonic()+40
            while True:
                result=guest.json('GET',status_url)
                if result['state']=='ready':break
                assert result['state']=='pending',result
                assert time.monotonic()<deadline,'Preview job timed out';time.sleep(0.5)
            preview=guest.request('GET',url);assert preview.status_code==200 and preview.content[4:8]==b'ftyp';previews.append(preview.content)
            part=guest.request('GET',url,headers={'Range':'bytes=0-31'});assert part.status_code==206 and part.content==preview.content[:32]
            disk=work/(str(len(previews))+'-clean.mp4');disk.write_bytes(preview.content)
            ffprobe=ROOT/'src-tauri/resources/ffmpeg/ffprobe-x86_64-pc-windows-msvc.exe'
            if ffprobe.is_file():
                tags=subprocess.run([str(ffprobe),'-v','error','-show_format','-show_streams','-of','json',str(disk)],capture_output=True,text=True,encoding='utf-8',check=True,timeout=15,creationflags=0x08000000).stdout
                assert all(value not in tags for value in ['PRIVATE TITLE','PRIVATE COMMENT','+22.1234','2001-01-01'])
            else:assert all(value not in preview.content for value in [b'PRIVATE TITLE',b'PRIVATE COMMENT',b'+22.1234',b'2001-01-01'])
        assert len(previews)==3
        jobs=desktop.json('GET','/api/jobs/')['results'];assert sum(j['job_type']==902 and j['finished'] and not j['failed'] for j in jobs)>=3
        passed('Durable real FFmpeg previews strip embedded private video metadata for ordinary video, paired Live Photo and appended-motion JPEG; video Range works')
        # Reuse one generated job to check cancellation, retry and recovery.
        smoke.clean_up(app)
        with cat.state() as c:
            job=dict(c.execute("SELECT * FROM analysis_jobs WHERE kind='sharing_media' AND state='done' ORDER BY id LIMIT 1").fetchone());item=json.loads(job['payload'])[0]
            cache=Path(cfg['cachePath'])/'sharing-media'/item['key'][:2]/(item['key']+'.mp4')
            assert cache.resolve().is_relative_to(work.resolve());cache.unlink()
            c.execute("UPDATE analysis_jobs SET state='pending',cancel=0,finished=NULL,cursor=0 WHERE id=?",(job['id'],))
        from fusion_analysis import cancel
        before=cat.setting('native_analysis_enabled');cancel(cat,job['id'],{'one'});assert cat.setting('native_analysis_enabled')==before
        app.start(web);smoke.wait_ready(app,desktop)
        retry=creator.json('POST','/api/fusion-shares/'+link['id']+'/retry-media/',json={});assert retry['retried']==1
        deadline=time.monotonic()+30
        while True:
            with cat.state() as c:state=c.execute('SELECT state FROM analysis_jobs WHERE id=?',(job['id'],)).fetchone()[0]
            if state=='done':break
            assert state!='failed' and time.monotonic()<deadline,state;time.sleep(0.5)
        smoke.clean_up(app);cache.unlink()
        with cat.state() as c:c.execute("UPDATE analysis_jobs SET state='running',cancel=0,finished=NULL,cursor=0,updated=?,lease='abandoned-process' WHERE id=?",(int(time.time())-130,job['id']))
        app.start(web);smoke.wait_ready(app,desktop);deadline=time.monotonic()+30
        while True:
            with cat.state() as c:resumed=dict(c.execute('SELECT * FROM analysis_jobs WHERE id=?',(job['id'],)).fetchone())
            if resumed['state']=='done':break
            assert resumed['state']!='failed' and time.monotonic()<deadline,resumed['state'];time.sleep(0.5)
        assert resumed['lease']!='abandoned-process' and cache.is_file()
        passed('Cancelling a shared-media job leaves AI subscriptions unchanged; owner retry and service-restart reclamation recover the same durable job with a new lease')
        source_path=Path(original_photo['path']);saved=source_path.read_bytes();source_path.write_bytes(saved+b'changed')
        response=guest.request('GET',old['thumbnail_url']);assert response.status_code==403
        active_wire=guest.json('GET',endpoint(reissued)+'photos/')['results'][0];response=guest.request('GET',active_wire['thumbnail_url']);assert response.status_code==503 and str(source_path) not in response.text
        source_path.write_bytes(saved);os.utime(source_path,(1700000000,1700000000))
        assert guest.request('GET',active_wire['thumbnail_url']).status_code==200
        passed('Changed source bytes are refused without leaking a path; restored generated original can be read again')
        throttle=create(dict(body,password='throttle-password'));throttle_base=endpoint(throttle);statuses=[guest.request('POST',throttle_base+'unlock/',json={'password':'wrong'}).status_code for _ in range(11)]
        assert statuses==[403]*10+[429],statuses
        with cat.state() as c:c.execute('UPDATE shares SET expires_at=1 WHERE id=?',(link['id'],))
        check_closed(guest,base+'photos/');check_closed(guest,image['thumbnail_url'])
        cfg['enabled']=False;manifest.write_text(json.dumps(cfg),encoding='utf-8');check_closed(guest,private+'photos/');cfg['enabled']=True;manifest.write_text(json.dumps(cfg),encoding='utf-8')
        data=accounts['share_creator'];desktop.json('POST','/api/fusion/accounts/',json={**data,'permissions':dict(upload=False,edit=False,delete=False,share=False)})
        check_closed(guest,endpoint(reissued)+'photos/')
        passed('Password checks are throttled; expiry, closing phone access and withdrawing the creator share permission close both detail and media')
        assert originals=={p:hashlib.sha256(Path(p).read_bytes()).hexdigest() for p in originals}
        with sqlite3.connect(layout.data/'db/librephotos.sqlite3') as c:assert c.execute('SELECT COUNT(*) FROM api_photo').fetchone()[0]==0
        passed('All generated original bytes unchanged and no copied LibrePhotos photo catalog')
        report=dict(passed=True,checks=checks,scope='Real isolated Windows HTTP, generated native SQLite and originals, password cookies, separate account grants, JPEG and real FFmpeg video/motion; no GUI/mobile claim',shapes=shapes)
        (reports/'share-http-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
        (reports/'qa-private.json').write_text(json.dumps(dict(work=str(work),manifest=str(manifest),url=desktop.base_url,accounts=accounts)),encoding='utf-8')
        if keep:
            for data in accounts.values():desktop.json('POST','/api/fusion/accounts/',json=data)
        deadline=time.monotonic()+3*3600
        while keep and time.monotonic()<deadline and not (reports/'fixture.stop').exists():time.sleep(1)
    finally:
        for client in clients:client.session.close()
        smoke.clean_up(app)

if __name__=='__main__':main('--keep' in sys.argv)
