from pathlib import Path
import hashlib,json,os,re,secrets,sqlite3,subprocess,sys,time,uuid
from PIL import Image
ROOT=Path(__file__).resolve().parent.parent
sys.path.insert(0,str(ROOT/'mobile-client/apps/backend/scripts'))
import smoke_standalone as smoke
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_catalog import Catalog

def database(path,source,upload):
    c=sqlite3.connect(path)
    text=(ROOT/'src-tauri/src/t_sqlite.rs').read_text(encoding='utf-8')
    for name in ('albums','afolders','afiles','athumbs','atags','afile_tags','acollections','acollections_files'):
        sql=re.search(r'"(CREATE TABLE IF NOT EXISTS '+name+r' \(.*?\))"',text,re.S)
        assert sql,name
        c.execute(sql[1])
    cols={x[1] for x in c.execute('pragma table_info(albums)')}
    for name,kind in [('file_types','INTEGER DEFAULT 7'),('small_image_filter','INTEGER DEFAULT 0'),('excluded_folders',"TEXT DEFAULT '[]'")]:
        if name not in cols:c.execute('ALTER TABLE albums ADD COLUMN '+name+' '+kind)
    for i,folder in enumerate((source,upload),1):
        c.execute('INSERT INTO albums(id,name,path,created_at,modified_at) VALUES (?,?,?,?,?)',(i,'Originals' if i==1 else 'Phone backup',str(folder),1700000000,1700000000))
        c.execute('INSERT INTO afolders(id,album_id,name,path) VALUES (?,?,?,?)',(i,i,folder.name,str(folder)))
    for i in range(3):
        f=source/f'fixture-{i}.jpg';Image.new('RGB',(320,240),(100+i*60,70,90)).save(f)
        c.execute('INSERT INTO afiles(id,folder_id,name,size,file_type,created_at,modified_at,taken_date,width,height,is_favorite,comments) VALUES (?,1,?,?,1,1700000000,1700000000,1700000000,320,240,0,?)',(i+1,f.name,f.stat().st_size,'fixture'))
    c.execute("INSERT INTO atags VALUES (1,'Desktop tag')")
    c.execute('INSERT INTO afile_tags VALUES (1,1)')
    c.execute("INSERT INTO acollections(id,name,sort_order,created_at,updated_at) VALUES (1,'Desktop collection',0,1700000000,1700000000)")
    c.execute('INSERT INTO acollections_files VALUES (1,1,1700000000)');c.commit();c.close()

def main(qa_file=None, wait_for_ui=True):
    work=ROOT/'work/desktop-host'/('service-'+uuid.uuid4().hex[:8]);layout=smoke.Layout(work);layout.create()
    cfg={'secret':secrets.token_hex(32),'statePath':str(work/'bridge.sqlite3'),'currentLibrary':'one','enabled':False,'host':'127.0.0.1','cachePath':str(work/'thumbs'),'ffmpeg':str(ROOT/'src-tauri/resources/ffmpeg/ffmpeg-x86_64-pc-windows-msvc.exe'),'libraries':[]}
    for key in ('one','two'):
        source=layout.library/key/'originals';source.mkdir(parents=True);upload=layout.library/key/'phone'/'originals';upload.mkdir(parents=True)
        db=work/(key+'.db');database(db,source,upload)
        cfg['libraries'].append(dict(id=key,name='Library '+key,database=str(db),uploadPath=str(upload),uploadView=str(upload.parent)))
    cfg.update(ownerScan=str(layout.library/'one'),ownerUpload=cfg['libraries'][0]['uploadPath'])
    manifest=work/'host-private.json'
    def save():manifest.write_text(json.dumps(cfg),encoding='utf-8')
    save();web,*ports=smoke.free_ports(1+len(smoke.SERVICES));env=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)))
    env.update(DJANGO_SETTINGS_MODULE='fusion_settings',PHOTO_FUSION_HOST_CONFIG=str(manifest),ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
    app=smoke.App([str(ROOT/'src-tauri/resources/librephotos/librephotos.exe')],layout,env);desktop=smoke.Api(f'http://127.0.0.1:{web}');desktop.session.headers['X-Photo-Fusion-Desktop']=cfg['secret']
    phone=smoke.Api(desktop.base_url);checks=[];shapes={}
    def check(label):checks.append(label);print('PASS '+label,flush=True)
    try:
        app.start(web);smoke.wait_ready(app,desktop)
        assert desktop.json('GET','/api/firsttimesetup/')['isFirstTimeSetup'] is False
        owner=desktop.json('GET','/api/fusion/desktop/');shapes['owner']=owner['user'];check('Desktop bootstraps without a password or sign-in form')
        assert owner['user']['photo_count']==3
        with sqlite3.connect(layout.data/'db/librephotos.sqlite3') as c:assert c.execute('SELECT COUNT(*) FROM api_photo').fetchone()[0]==0
        check('Existing Photo Fusion photos visible before LibrePhotos indexing')
        account=dict(username='fixture_phone',password=secrets.token_urlsafe(18),libraries=['one'],uploadLibrary='one',enabled=True)
        user=desktop.json('POST','/api/fusion/accounts/',json=account);uid=user['id']
        assert phone.request('POST','/api/auth/token/obtain/',json=account).status_code==401
        cfg['enabled']=True;save();tokens=phone.json('POST','/api/auth/token/obtain/',json=account);phone.authenticate(tokens['access'])
        assert phone.request('POST','/api/auth/token/obtain/',json={**account,'password':'wrongpassword'}).status_code==401
        shapes['user']=phone.json('GET',f'/api/user/{uid}/');check('Computer-configured phone password authenticates; disabled/wrong password refused')
        assert phone.request('GET','/api/fusion/status/').status_code==403
        hidden=Catalog(cfg).photos({'libraries':'["two"]'})[0]
        assert phone.request('GET','/media/photos/'+hidden['image_hash']).status_code==403
        assert phone.request('GET','/api/photos/'+hidden['image_hash']+'/').status_code==403
        assert phone.request('GET',f'/api/user/{owner["user"]["id"]}/').status_code==403
        check('Phone cannot access desktop management, other users, or ungranted library media')
        feed=phone.json('GET','/api/sync/photos/?page_size=2');shapes['syncPhotos']=feed;assert len(feed['items'])==2 and feed['next_cursor']
        second=phone.json('GET','/api/sync/photos/',params={'cursor':feed['next_cursor'],'page_size':2});assert len(second['items'])==1
        cursor=second['next_cursor'];empty=phone.json('GET','/api/sync/photos/',params={'cursor':cursor});shapes['delta']=empty;assert empty['items']==[] and 'total' not in empty
        check('Official Android delta sync reads scoped PF photos with stable cursor pagination')
        p=Catalog(cfg).photos({'libraries':'["one"]'})[0];hash=p['image_hash'];shapes['photo']=phone.json('GET','/api/photos/'+hash+'/')
        thumb=phone.request('GET','/media/square_thumbnails/'+hash);assert thumb.status_code==200 and thumb.content[:2]==b'\xff\xd8'
        original=Path(p['path']).read_bytes();r=phone.request('GET','/media/photos/'+hash,headers={'Range':'bytes=3-24'});assert r.status_code==206 and r.content==original[3:25];check('Real PF thumbnails and original byte-range streaming')
        phone.json('POST','/api/photosedit/favorite/',json={'image_hashes':[hash],'favorite':True})
        phone.json('POST','/api/photosedit/savecaption/',json={'image_hash':hash,'caption':'Phone caption'})
        with sqlite3.connect(work/'one.db') as c:assert c.execute('SELECT is_favorite,comments FROM afiles WHERE id=?',(p['id'],)).fetchone()==(1,'Phone caption')
        delta=phone.json('GET','/api/sync/photos/',params={'cursor':cursor});assert len(delta['items'])==1 and delta['items'][0]['is_favorite'];check('Phone favorite/caption write directly into desktop PF database and sync as delta')
        albums=phone.json('GET','/api/albums/user/list/');assert len(albums['results'])==3;shapes['albums']=albums
        made=phone.json('POST','/api/albums/user/edit/',json={'title':'Phone collection'})
        phone.json('PATCH',f'/api/albums/user/edit/{made["id"]}/',json={'photos':[hash],'title':'Renamed collection'})
        phone.json('PATCH',f'/api/albums/user/{made["id"]}/',json={'title':'Renamed collection'})
        detail=phone.json('GET',f'/api/albums/user/{made["id"]}/');assert detail['photo_count']==1
        with sqlite3.connect(work/'one.db') as c:assert c.execute("SELECT COUNT(*) FROM acollections WHERE name='Renamed collection'").fetchone()[0]==1
        shapes['syncAlbums']=phone.json('GET','/api/sync/albums/user/');shapes['syncTags']=phone.json('GET','/api/sync/albums/tag/');check('Desktop directories, actual PF tags and two-way collections use the same catalog')
        # Real official multipart chunk upload, then its completion, with no LP scan prerequisite.
        upload=work/'new-phone-image.jpg';Image.new('RGB',(600,400),(25,180,130)).save(upload);data=upload.read_bytes();md5=hashlib.md5(data).hexdigest()
        part=phone.json('POST','/api/upload/',data={'offset':'0','md5':md5},files={'file':(upload.name,data,'image/jpeg')},headers={'Content-Range':f'bytes 0-{len(data)-1}/{len(data)}'})
        completed=phone.json('POST','/api/upload/complete/',data={'upload_id':part['upload_id'],'md5':md5,'filename':upload.name})
        row=next(x for x in Catalog(cfg).photos({'libraries':'["one"]'}) if x['name']==upload.name)
        assert Path(row['path']).read_bytes()==data;assert phone.json('GET',f'/api/user/{uid}/')['photo_count']==4
        assert phone.json('GET','/api/photos/'+md5+str(uid)+'/')['image_path']==[upload.name]
        assert phone.json('GET','/api/exists/'+md5+str(uid))['exists'] is True
        sync=phone.json('GET','/api/sync/photos/');assert any(p['image_hash']==md5+str(uid) for p in sync['items'])
        check('Actual official chunked upload publishes original bytes immediately into authoritative PF catalog with Android hash dedup')
        old=tokens['refresh'];account['enabled']=False;desktop.json('POST','/api/fusion/accounts/',json=account)
        assert phone.request('GET','/api/sync/photos/').status_code==401 and phone.request('POST','/api/auth/token/refresh/',json={'refresh':old}).status_code==401;check('Revoking phone access invalidates existing access and refresh tokens')
        # Regression: upload folder may already be covered by a parent PF root.
        with sqlite3.connect(work/'one.db') as c:
            c.execute('UPDATE albums SET path=? WHERE id=2',(str(Path(cfg['libraries'][0]['uploadPath']).parent),));c.commit()
        nested=Path(cfg['libraries'][0]['uploadPath'])/'covered-parent.jpg';Image.new('RGB',(50,50),'navy').save(nested)
        Catalog(cfg).import_uploads('one');assert any(p['name']==nested.name for p in Catalog(cfg).photos({'libraries':'["one"]'}))
        check('Upload indexing works when its target is already covered by an existing parent directory')
        # Persist only fixture connection information for UI QA; never production credentials.
        account['enabled']=True;desktop.json('POST','/api/fusion/accounts/',json=account)
        cfg['enabled']=False;save();assert desktop.json('GET','/api/albums/user/list/')['count']>=3;check('Desktop remains available while phone access is disabled')
        result=dict(checks=checks,shapes=shapes,url=desktop.base_url,work=str(work),manifest=str(manifest),nonce=cfg['secret'],currentLibrary='one',libraryId='one',account=account)
        (qa_file or ROOT/'work/desktop-host/qa.json').write_text(json.dumps(result),encoding='utf-8')
        print('COMPLETE '+str(len(checks))+' real-service checks; waiting for UI QA.',flush=True)
        deadline=time.monotonic()+3600
        while wait_for_ui and time.monotonic()<deadline and not (work/'stop').exists():time.sleep(2)
    finally:smoke.clean_up(app)

if __name__=='__main__':
    import argparse
    parser=argparse.ArgumentParser();parser.add_argument('--qa-file',type=Path);parser.add_argument('--no-wait',action='store_true');args=parser.parse_args()
    main(args.qa_file,not args.no_wait)
