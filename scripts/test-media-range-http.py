"""Actual frozen HTTP service, generated motion pairs and Range semantics.

No personal originals, physical phone, native GUI, or real Apple camera pair
are used. Set FUSION_RANGE_RUNTIME to test an earlier published runtime.
"""
from pathlib import Path
import hashlib,importlib.util,io,json,os,secrets,sqlite3,subprocess,sys,uuid
from PIL import Image
ROOT=Path(__file__).resolve().parent.parent
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
spec=importlib.util.spec_from_file_location('range_fixture',ROOT/'scripts/test-desktop-host.py')
fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
from fusion_catalog import Catalog
smoke=fixture.smoke

def main():
 output_root=Path(os.environ.get('FUSION_RANGE_WORK',ROOT/'work/phase5/media-range-http')).resolve();output_root.mkdir(parents=True,exist_ok=True)
 legacy_schema=os.environ.get('FUSION_RANGE_LEGACY_DB')=='1'
 work=output_root/('range-http-'+uuid.uuid4().hex[:8]);layout=smoke.Layout(work);layout.create()
 originals=layout.library/'one/originals';upload=layout.library/'one/phone/originals';originals.mkdir(parents=True);upload.mkdir(parents=True)
 database=work/'generated.db';fixture.database(database,originals,upload)
 ffmpeg=ROOT/'src-tauri/resources/ffmpeg/ffmpeg-x86_64-pc-windows-msvc.exe'
 video=originals/'generated-video.mp4'
 subprocess.run([str(ffmpeg),'-v','error','-f','lavfi','-i','color=c=blue:s=128x96:r=12','-t','1','-c:v','libx264','-pix_fmt','yuv420p',str(video)],check=True,capture_output=True,timeout=30,creationflags=subprocess.CREATE_NO_WINDOW)
 clip=video.read_bytes();buffer=io.BytesIO();Image.new('RGB',(128,96),'orange').save(buffer,format='JPEG');jpeg=buffer.getvalue()
 embedded=originals/'动态样本.jpg';embedded.write_bytes(jpeg+clip)
 bounded=originals/'带尾部动态样本.jpg';bounded.write_bytes(jpeg+clip+b'PRIVATE_SEF_TRAILER')
 apple=originals/'苹果样本.JPG';apple.write_bytes(jpeg)
 paired=originals/'苹果样本.MOV';paired.write_bytes(clip)
 empty=originals/'empty.jpg';empty.write_bytes(b'')
 with sqlite3.connect(database) as c:
  if not legacy_schema:
   c.execute('ALTER TABLE afiles ADD COLUMN motion_photo_length INTEGER')
   c.execute('ALTER TABLE afiles ADD COLUMN motion_photo_detector_version INTEGER')
   c.execute('ALTER TABLE afiles ADD COLUMN motion_photo_source_sha256 TEXT')
  entries=[(10,video,2),(11,embedded,1),(12,apple,1),(13,paired,2),(14,empty,1)]
  if not legacy_schema:entries.append((15,bounded,1))
  for id,path,kind in entries:
   c.execute('INSERT INTO afiles(id,folder_id,name,size,file_type,width,height,taken_date,duration,created_at,modified_at) VALUES (?,1,?,?,?,128,96,1700000000,1000,1700000000,1700000000)',(id,path.name,path.stat().st_size,kind))
  c.execute("UPDATE afiles SET motion_photo_offset=?,media_subtype='motion_photo' WHERE id=11",(len(jpeg),))
  if not legacy_schema:c.execute("UPDATE afiles SET motion_photo_offset=?,motion_photo_length=?,motion_photo_detector_version=2,motion_photo_source_sha256=?,media_subtype='motion_photo' WHERE id=15",(len(jpeg),len(clip),hashlib.sha256(bounded.read_bytes()).hexdigest()))
  c.execute("UPDATE afiles SET live_photo_video_id=13,content_identifier='generated-live-id',media_subtype='live_photo' WHERE id=12")
  if not legacy_schema:c.execute("UPDATE afiles SET motion_photo_length=1,motion_photo_detector_version=2,motion_photo_source_sha256='invalid' WHERE id=12")
  c.execute("UPDATE afiles SET content_identifier='generated-live-id' WHERE id=13")
 original_hashes={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in [video,embedded,apple,paired,empty,bounded]}
 cfg=dict(secret=secrets.token_hex(32),statePath=str(work/'bridge.sqlite3'),currentLibrary='one',enabled=True,host='127.0.0.1',cachePath=str(work/'thumbs'),ffmpeg=str(ffmpeg),ownerScan=str(layout.library/'one'),ownerUpload=str(upload),libraries=[dict(id='one',name='generated',database=str(database),uploadPath=str(upload),uploadView=str(upload.parent))])
 manifest=work/'host-private.json';manifest.write_text(json.dumps(cfg),encoding='utf-8')
 web,*ports=smoke.free_ports(1+len(smoke.SERVICES));env=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)))
 env.update(DJANGO_SETTINGS_MODULE='fusion_settings',PHOTO_FUSION_HOST_CONFIG=str(manifest),ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
 runtime=Path(os.environ.get('FUSION_RANGE_RUNTIME',str(ROOT/'src-tauri/resources/librephotos')))
 app=smoke.App([str(runtime/'librephotos.exe')],layout,env);desktop=smoke.Api(f'http://127.0.0.1:{web}');desktop.session.trust_env=False;desktop.session.headers['X-Photo-Fusion-Desktop']=cfg['secret'];phone=smoke.Api(desktop.base_url);phone.session.trust_env=False
 checks=[];failures=[]
 def check(label,condition,**details):
  checks.append(label)
  if not condition:failures.append(dict(check=label,**details))
 try:
  app.start(web);smoke.wait_ready(app,desktop)
  account=dict(username='range_fixture',password=secrets.token_urlsafe(20),libraries=['one'],uploadLibrary='one',enabled=True,permissions=dict(upload=False,edit=False,delete=False,share=False));user=desktop.json('POST','/api/fusion/accounts/',json=account);phone.authenticate(phone.json('POST','/api/auth/token/obtain/',json=account)['access'])
  cat=Catalog(cfg);grant={'libraries':'["one"]','user_id':user['id']};photos={p['id']:p for p in cat.photos(grant)}
  targets=[('video','/media/photos/'+photos[10]['image_hash']+'.mp4',clip),('android','/media/embedded_media/'+photos[11]['image_hash']+'_motion',clip),('apple-pair','/media/embedded_media/'+photos[12]['image_hash']+'_motion',clip)]
  if not legacy_schema:targets.append(('bounded-motion','/media/embedded_media/'+photos[15]['image_hash']+'_motion',clip))
  for label,url,payload in targets:
   full=phone.request('GET',url);check(label+' full',full.status_code==200 and full.content==payload and full.headers.get('Content-Length')==str(len(payload)) and full.headers.get('Cache-Control')=='no-store',status=full.status_code)
   for header,start,end in [('bytes=0-0',0,0),('bytes=7-110',7,110),('bytes=10-',10,len(payload)-1),('bytes=-64',len(payload)-64,len(payload)-1),('Bytes=-64',len(payload)-64,len(payload)-1),('bytes=-999999',0,len(payload)-1),('bytes='+str(len(payload)-1)+'-',len(payload)-1,len(payload)-1)]:
    response=phone.request('GET',url,headers={'Range':header});expected=f'bytes {start}-{end}/{len(payload)}'
    check(label+' '+header,response.status_code==206 and response.content==payload[start:end+1] and response.headers.get('Content-Range')==expected and response.headers.get('Accept-Ranges')=='bytes',status=response.status_code,contentRange=response.headers.get('Content-Range'))
   for header in ('bytes='+str(len(payload))+'-','bytes=-0','bytes=9-8'):
    response=phone.request('GET',url,headers={'Range':header})
    check(label+' unsatisfiable '+header,response.status_code==416 and response.headers.get('Content-Range')==f'bytes */{len(payload)}',status=response.status_code,contentRange=response.headers.get('Content-Range'))
   bad=phone.request('GET',url,headers={'Range':'bytes=0-1,4-5'});check(label+' unsupported multirange',bad.status_code==400,status=bad.status_code)
   unauth=smoke.Api(desktop.base_url);unauth.session.trust_env=False;denied=unauth.request('GET',url,headers={'Range':'bytes=-64'});check(label+' unauthorized',denied.status_code in (401,403),status=denied.status_code)
  if not legacy_schema:
   bounded_url='/media/embedded_media/'+photos[15]['image_hash']+'_motion'
   original_url='/media/photos/'+photos[15]['image_hash']
   original=phone.request('GET',original_url)
   check('bounded still original remains intact',original.status_code==200 and original.content==bounded.read_bytes(),status=original.status_code)
   for bad_length in (0,-1,len(clip)+len(b'PRIVATE_SEF_TRAILER')+1):
    with sqlite3.connect(database) as c:c.execute('UPDATE afiles SET motion_photo_length=? WHERE id=15',(bad_length,))
    response=phone.request('GET',bounded_url)
    check('bounded motion invalid length '+str(bad_length),response.status_code==503 and b'PRIVATE_SEF_TRAILER' not in response.content,status=response.status_code)
   with sqlite3.connect(database) as c:c.execute('UPDATE afiles SET motion_photo_length=? WHERE id=15',(len(clip),))
   with sqlite3.connect(database) as c:c.execute("UPDATE afiles SET motion_photo_source_sha256=? WHERE id=15",('0'*64,))
   response=phone.request('GET',bounded_url)
   check('bounded motion rejects wrong source digest',response.status_code==503 and b'PRIVATE_SEF_TRAILER' not in response.content,status=response.status_code)
   with sqlite3.connect(database) as c:c.execute('UPDATE afiles SET motion_photo_source_sha256=? WHERE id=15',(original_hashes[bounded.name],))
   before_stat=bounded.stat();original_bytes=bounded.read_bytes();bounded.write_bytes(original_bytes[:-1]+bytes([original_bytes[-1]^1]));os.utime(bounded,ns=(before_stat.st_atime_ns,before_stat.st_mtime_ns))
   try:
    response=phone.request('GET',bounded_url)
    check('bounded motion rejects same-size restored-mtime edit',response.status_code==503,status=response.status_code)
   finally:
    bounded.write_bytes(original_bytes);os.utime(bounded,ns=(before_stat.st_atime_ns,before_stat.st_mtime_ns))
  empty_url='/media/photos/'+photos[14]['image_hash'];response=phone.request('GET',empty_url)
  check('empty original remains readable',response.status_code==200 and response.content==b'' and response.headers.get('Content-Length')=='0',status=response.status_code)
  response=phone.request('GET',empty_url,headers={'Range':'bytes=0-0'});check('empty original range returns 416',response.status_code==416 and response.headers.get('Content-Range')=='bytes */0',status=response.status_code,contentRange=response.headers.get('Content-Range'))
  assert {p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in [video,embedded,apple,paired,empty,bounded]}==original_hashes
  report=dict(passed=not failures,checks=len(checks),failures=failures,actualFrozenHttp=True,generatedSourcesUnchanged=True,runtime=str(runtime),work=str(work),scope=__doc__)
  output=output_root/('range-http-before.json' if os.environ.get('FUSION_RANGE_BEFORE')=='1' else 'range-http-after.json')
  output.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
  print(json.dumps(report,ensure_ascii=False,indent=2),flush=True)
  if failures:raise AssertionError(str(len(failures))+' media HTTP Range cases failed')
 finally:smoke.clean_up(app)

if __name__=='__main__':main()
