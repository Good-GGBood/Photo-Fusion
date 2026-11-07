"""Real standalone service regression for native media types and live resources."""
from pathlib import Path
import hashlib
import importlib.util
import io
import json
import os
import secrets
import sqlite3
import subprocess
import sys
import uuid
from PIL import Image

ROOT=Path(__file__).resolve().parent.parent
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
sys.path.insert(0,str(ROOT/'mobile-client/apps/backend/scripts'))
from fusion_catalog import Catalog
from fusion_media import DATA, media_kind
import smoke_standalone as smoke
spec=importlib.util.spec_from_file_location('host_fixture',ROOT/'scripts/test-desktop-host.py')
fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)


def main():
    work=ROOT/'work/integration-phase3'/('media-'+uuid.uuid4().hex[:8])
    layout=smoke.Layout(work);layout.create()
    source=layout.library/'one/originals';source.mkdir(parents=True)
    upload=layout.library/'one/phone/originals';upload.mkdir(parents=True)
    db=work/'one.db';fixture.database(db,source,upload)
    ffmpeg=ROOT/'src-tauri/resources/ffmpeg/ffmpeg-x86_64-pc-windows-msvc.exe'
    video=source/'Native-Video.mp4'
    subprocess.run([str(ffmpeg),'-v','error','-f','lavfi','-i','color=c=blue:s=320x180:r=10',
        '-t','1.2','-c:v','libx264','-pix_fmt','yuv420p','-metadata','creation_time=2025-09-16T12:04:25Z',str(video)],check=True,creationflags=0x08000000)
    image=io.BytesIO();Image.new('RGB',(320,240),'orange').save(image,format='JPEG');jpeg=image.getvalue()
    motion=source/'Android-Motion.jpg';motion.write_bytes(jpeg+video.read_bytes())
    apple=source/'Apple-Live.JPG';apple.write_bytes(jpeg)
    paired=source/'Apple-Live.MOV';paired.write_bytes(video.read_bytes())
    legacy=upload/'Legacy-Video.mp4'
    subprocess.run([str(ffmpeg),'-v','error','-i',str(video),'-c','copy','-metadata','title=Legacy fixture',str(legacy)],check=True,creationflags=0x08000000)
    # Metadata-only RAW fixture checks enum/cache behavior, not a fake RAW decode.
    raw=source/'Native-RAW.dng';raw.write_bytes(b'RAW metadata contract fixture')
    nested=source/'nested';nested.mkdir();(source/'fixture-2.jpg').rename(nested/'fixture-2.jpg')
    with sqlite3.connect(db) as c:
        c.execute('INSERT INTO afolders(id,album_id,name,path,is_excluded_from_search) VALUES (3,1,?,?,0)',(nested.name,str(nested)))
        c.execute('UPDATE afiles SET folder_id=3 WHERE id=3')
        for fid,path,kind in [(10,video,2),(11,raw,3),(12,motion,1),(13,apple,1),(14,paired,2)]:
            c.execute('INSERT INTO afiles(id,folder_id,name,size,file_type,width,height,taken_date,duration,created_at,modified_at) VALUES (?,1,?,?,?,320,240,1758024265,1200,1700000000,1700000000)',(fid,path.name,path.stat().st_size,kind))
        c.execute('INSERT INTO athumbs(file_id,error_code,thumb_data) VALUES (?,0,?)',(11,jpeg))
        c.execute("UPDATE afiles SET motion_photo_offset=?,media_subtype='motion_photo' WHERE id=12",(len(jpeg),))
        c.execute("UPDATE afiles SET live_photo_video_id=14,content_identifier='fixture-live-id',media_subtype='live_photo' WHERE id=13")
        c.execute("UPDATE afiles SET content_identifier='fixture-live-id' WHERE id=14")
        c.execute("UPDATE afiles SET geo_cc='CN',geo_admin1='Guangxi',geo_name='Nanning',gps_latitude=22.82,gps_longitude=108.30 WHERE id IN (1,2)")
        c.execute("UPDATE afiles SET geo_cc='CN',geo_admin1='Guizhou',geo_name='Duyun',gps_latitude=26.26,gps_longitude=107.52 WHERE id=3")
        c.execute("INSERT INTO afiles(id,folder_id,name,size,file_type,width,height,taken_date,duration,is_favorite,comments) VALUES (20,2,?,?,3,320,180,1758024265,1200,1,'Keep legacy metadata')",(legacy.name,legacy.stat().st_size))
    cfg=dict(secret=secrets.token_hex(32),statePath=str(work/'bridge.sqlite3'),currentLibrary='one',enabled=True,host='127.0.0.1',cachePath=str(work/'thumbs'),ffmpeg=str(ffmpeg),
        ownerScan=str(layout.library/'one'),ownerUpload=str(upload),libraries=[dict(id='one',name='Media fixture',database=str(db),uploadPath=str(upload),uploadView=str(upload.parent))])
    manifest=work/'host-private.json';manifest.write_text(json.dumps(cfg))
    web,*ports=smoke.free_ports(1+len(smoke.SERVICES));env=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)))
    env.update(DJANGO_SETTINGS_MODULE='fusion_settings',PHOTO_FUSION_HOST_CONFIG=str(manifest),ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
    app=smoke.App([str(ROOT/'src-tauri/resources/librephotos/librephotos.exe')],layout,env)
    desktop=smoke.Api(f'http://127.0.0.1:{web}');desktop.session.headers['X-Photo-Fusion-Desktop']=cfg['secret'];phone=smoke.Api(desktop.base_url)
    checks=[];shapes={}
    def passed(label):checks.append(label);print('PASS '+label,flush=True)
    try:
        app.start(web);smoke.wait_ready(app,desktop)
        account=dict(username='media_fixture',password=secrets.token_urlsafe(20),libraries=['one'],uploadLibrary='one',enabled=True)
        uid=desktop.json('POST','/api/fusion/accounts/',json=account)['id']
        phone.authenticate(phone.json('POST','/api/auth/token/obtain/',json=account)['access'])
        grant={'libraries':'["one"]','user_id':uid};cat=Catalog(cfg)
        photo=lambda fid: next(p for p in cat.photos(grant) if p['id']==fid)
        assert DATA['kindIds']==dict(image=1,video=2,raw=3)
        assert media_kind('A.MP4')==2 and media_kind('A.CR3')==3 and media_kind('A.HEIC')==1 and media_kind('disabled.x3f')==0
        detail=phone.json('GET','/api/photos/'+photo(10)['image_hash']+'/');assert detail['video'] is True and detail['type']=='video'
        raw_detail=phone.json('GET','/api/photos/'+photo(11)['image_hash']+'/');assert raw_detail['video'] is False and raw_detail['type']=='image'
        shapes.update(video=detail,raw=raw_detail)
        passed('Native image=1/video=2/RAW=3 enum and case-insensitive format contract match mobile details')
        feed=phone.json('GET','/api/sync/photos/');assert next(p for p in feed['items'] if p['file_name']==video.name)['type']=='video'
        assert next(p for p in feed['items'] if p['file_name']==raw.name)['type']=='image'
        assert len(feed['items'])==8 and not any(p['file_name']==paired.name for p in feed['items'])
        for query,count in [('video=true',2),('photo=true',6)]:
            result=phone.json('GET','/api/albums/date/list/?'+query);assert sum(g['numberOfItems'] for g in result['results'])==count
        passed('Mobile sync and photo/video filters agree; paired Apple video is not a second timeline item')
        with sqlite3.connect(db) as c:assert c.execute('SELECT file_type,is_favorite,comments FROM afiles WHERE id=20').fetchone()==(2,1,'Keep legacy metadata')
        passed('Service startup repairs legacy upload video type while retaining the same row and user metadata')
        thumb=phone.request('GET','/media/square_thumbnails/'+photo(10)['image_hash']);assert thumb.status_code==200
        with Image.open(io.BytesIO(thumb.content)) as image:assert image.width<=640 and image.height<=640 and image.width/image.height==16/9
        cached=phone.request('GET','/media/thumbnails_big/'+photo(11)['image_hash']);assert cached.content==jpeg
        passed('Real H.264 video thumbnail generated by desktop FFmpeg; RAW uses existing native cached thumbnail')
        response=phone.request('GET','/media/photos/'+photo(10)['image_hash']+'.mp4',headers={'Range':'bytes=13-199'})
        assert response.status_code==206 and response.content==video.read_bytes()[13:200] and response.headers['Content-Range'].startswith('bytes 13-199/')
        for fid in (12,13):
            p=photo(fid);d=phone.json('GET','/api/photos/'+p['image_hash']+'/');assert len(d['embedded_media'])==1
            value=phone.request('GET','/media/embedded_media/'+p['image_hash']+'_motion',headers={'Range':'bytes=7-110'})
            assert value.status_code==206 and value.content==video.read_bytes()[7:111]
        passed('Video seeking and Android appended/Apple paired live resources return byte-exact Range 206 data')
        # Upload the actual video through official checksum/chunk completion.
        data=video.read_bytes();md5=hashlib.md5(data).hexdigest();name='Phone-Video.mp4'
        part=phone.json('POST','/api/upload/',data={'offset':'0','md5':md5},files={'file':(name,data,'video/mp4')},headers={'Content-Range':f'bytes 0-{len(data)-1}/{len(data)}'})
        phone.json('POST','/api/upload/complete/',data={'upload_id':part['upload_id'],'md5':md5,'filename':name})
        p=next(p for p in cat.photos(grant) if p['name']==name)
        assert p['file_type']==2 and (p['width'],p['height'],p['duration'])==(320,180,1200) and p['taken_date']==1758024265
        assert Path(p['path']).read_bytes()==data
        passed('Actual mobile upload publishes native video type, dimensions, duration and capture date while retaining original bytes')
        identity=p['uuid']
        with sqlite3.connect(db) as c:c.execute("UPDATE afiles SET file_type=3,width=NULL,height=NULL,duration=NULL,is_favorite=1,comments='Preserve my metadata' WHERE id=?",(p['id'],))
        cat.import_uploads('one');p=next(x for x in cat.photos(grant) if x['id']==p['id'])
        assert p['file_type']==2 and p['uuid']==identity and p['is_favorite']==1 and p['comments']=='Preserve my metadata' and p['duration']==1200
        passed('Legacy misclassified upload repaired in place without changing identity or user metadata')
        places=phone.json('GET','/api/albums/place/list/');assert len(places['results'])==4
        city=next(a for a in places['results'] if a['title']=='Nanning');assert city['photo_count']==2
        grouped=phone.json('GET',f'/api/albums/place/{city["id"]}/')['results']['grouped_photos']
        assert {p['id'] for g in grouped for p in g['items']}=={photo(1)['uuid'],photo(2)['uuid']}
        points=phone.json('GET','/api/locclust/');assert sorted(points)==sorted([[22.82,108.30,'Nanning'],[26.26,107.52,'Duyun']])
        sync=phone.json('GET','/api/sync/albums/place/');assert len(sync['items'])==4
        assert phone.json('GET','/api/sync/counts/')['place_albums']==4
        shapes.update(places=places,placeSync=sync,locationPoints=points)
        passed('Shared province/city albums, map GPS, sync feed and counts derive from the existing native photo rows')
        cursor=sync['next_cursor']
        with sqlite3.connect(db) as c:c.execute('UPDATE afolders SET is_excluded_from_search=1 WHERE id=1')
        assert not phone.json('GET','/api/albums/place/list/')['results'] and not phone.json('GET','/api/locclust/')
        delta=phone.json('GET','/api/sync/albums/place/',params={'cursor':cursor});assert len(delta['tombstones'])==4
        with sqlite3.connect(db) as c:c.execute('UPDATE afolders SET is_excluded_from_search=0 WHERE id=1')
        restored=phone.json('GET','/api/albums/place/list/')['results'];assert next(a for a in restored if a['title']=='Nanning')['id']==city['id']
        passed('Native search exclusion removes place/map results with sync tombstones; restoring retains stable place ids')
        report=dict(passed=True,checks=checks,shapes=shapes,scope='Real isolated LibrePhotos executable, PF SQLite and generated MP4/JPEG/live fixture bytes. RAW is a metadata/cache contract fixture; no RAW codec decode or physical-phone Live export claimed.')
        (ROOT/'work/integration-phase3/media-report.json').write_text(json.dumps(report,indent=2))
    finally:smoke.clean_up(app)


if __name__=='__main__':main()
