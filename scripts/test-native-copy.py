"""Real Rust metadata/pair preparation, bundled local worker and frozen HTTP.

Generated/retained generated fixtures only. The bounded native test bridge
invokes production preparation/envelope functions; Tauri window IPC is not run.
"""
from pathlib import Path
import argparse,hashlib,json,os,re,secrets,shutil,sqlite3,subprocess,sys,time,uuid
from PIL import Image
R=Path(__file__).resolve().parents[1];W=R/'work'/os.environ.get('FUSION_TEST_PHASE','integration-phase31');assert re.fullmatch(r'integration-phase[0-9]+',W.name)
sys.path.insert(0,str(R/'deployment/librephotos'));from fusion_native import call
from fusion_catalog import Catalog
sys.path.insert(0,str(R/'mobile-client/apps/backend/scripts'));import smoke_standalone as smoke
def read(p):return json.loads(Path(p).read_text(encoding='utf-8-sig'))
def sha(p):
 with Path(p).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def main():
 parser=argparse.ArgumentParser();parser.add_argument('--binary',type=Path);parser.add_argument('--keep',action='store_true');args=parser.parse_args();W.mkdir(exist_ok=True)
 if args.binary:binary=args.binary.resolve()
 else:
  assert read(R/'work'/(W.name+'-native-build-result.json'))['exitCode']==0
  data=(R/'work'/(W.name+'-native-build.log')).read_bytes();log=data.decode('utf-16' if data.startswith(b'\xff\xfe') else 'utf-8-sig');found=re.search(r'Executable unittests.*?\(([\s\S]+?\.exe)\)',log);assert found;binary=Path(re.sub(r'\r?\n[ \t]*','',found[1]))
 work=W/('native-copy-'+uuid.uuid4().hex[:8]);work.mkdir();native=R/'work/integration-phase17'/('copy31-'+uuid.uuid4().hex[:8]);native.mkdir();spec=work/'native-spec.json';spec.write_text(json.dumps(dict(work=str(native.resolve()))),encoding='utf-8')
 env={**os.environ,'FUSION_MEDIA_FIXTURE':str(spec.resolve()),'PATH':str(binary.parent.parent)+';'+os.environ['PATH']};output=(work/'native.log').open('wb');process=None;app=None;checks=[]
 def passed(label):checks.append(label);print('PASS',label,flush=True)
 def start_native():
  nonlocal process
  stop=native/'native.stop'
  if stop.exists():stop.unlink()
  ready=native/'native-ready-private.json';previous=ready.stat().st_mtime_ns if ready.exists() else 0
  process=subprocess.Popen([str(binary),'t_cloud::media_fixture::shared_media_native_fixture_service','--exact','--ignored','--nocapture','--test-threads=1'],cwd=R/'src-tauri',env=env,stdout=output,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
  deadline=time.monotonic()+100
  while not ready.exists() or ready.stat().st_mtime_ns<=previous:
   assert process.poll() is None,(work/'native.log').read_text(encoding='utf-8',errors='replace')[-3000:]
   assert time.monotonic()<deadline,'native metadata fixture ready timeout';time.sleep(.1)
  return read(ready)
 def stop_native():
  if process is not None and process.poll() is None:(native/'native.stop').write_text('stop');process.wait(timeout=30)
 python=R/'src-tauri/resources/mobile/python/python.exe';script=R/'src-tauri/resources/librephotos/fusion_local_files.py'
 try:
  ready=start_native();cfg=dict(secret=secrets.token_hex(32),statePath=str(work/'host.db'),currentLibrary='one',enabled=True,host='127.0.0.1',cachePath=ready['cachePath'],libraries=ready['libraries'],nativeBridge=ready['nativeBridge'],ffmpeg=str(R/'src-tauri/resources/ffmpeg/ffmpeg-x86_64-pc-windows-msvc.exe'),ownerScan=str(native/'one'),ownerUpload=ready['libraries'][0]['uploadPath']);config=work/'host-private.json'
  def save():config.write_text(json.dumps(cfg),encoding='utf-8')
  save();cat=Catalog(cfg);target=Path(ready['libraries'][0]['uploadPath']);inputs=native/'inputs';inputs.mkdir()
  with cat.db('one') as c:folder=c.execute('SELECT id FROM afolders WHERE path=?',(str(target),)).fetchone()[0]
  def prepare(path,operation='import',batch=None,destination=target,folder_id=folder,policy='keep_both'):
   return call(cfg,'copy_prepare',dict(source=str(path),target=str(destination),folder=folder_id,operation=operation,batch=batch,policy=policy))
  def worker(request):
   p=subprocess.run([str(python),'-B',str(script)],input=json.dumps(dict(config=cfg,request=request)).encode(),capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW)
   assert p.returncode==0,p.stderr[-1500:];result=json.loads(p.stdout);assert result.get('ok'),result;return result['value']
  original=inputs/'中文源照片.jpg';Image.new('RGB',(320,240),(180,80,25)).save(original);os.utime(original,ns=(0,0));(inputs/'中文源照片.jpg.XMP').write_bytes(b'generated XMP')
  original_bytes=sha(original);request=prepare(original);item=request['resources'][0];assert item['metadata']['width']==320 and item['metadata']['taken_date']==0
  value=worker(request);assert sha(Path(value['path']))==original_bytes and sha(original)==original_bytes and Path(value['path']+'.XMP').exists()
  with cat.db('one') as c:
   row=dict(c.execute('SELECT * FROM afiles WHERE id=?',(value['file_id'],)).fetchone());assert row['taken_date']==0 and row['width']==320 and row['height']==240
   actual_key=row['name_pinyin']
  assert actual_key==call(cfg,'file_name_keys',dict(names=[Path(value['path']).name]))['keys'][0]
  passed('Real Rust scanner metadata + bundled3.13 worker import a CJK photo/XMP with exact bytes, native pinyin and epoch0 in one native receipt')
  retained=Path(read(R/'work/integration-phase17/upload-media-reproduction.json')['fixture'])/'upload';assert retained.resolve().is_relative_to((R/'work').resolve())
  hashes={}
  for name in ['Apple-Live.JPG','Apple-Live.MOV']:
   p=retained/name;hashes[name]=sha(p);shutil.copy2(p,inputs/name)
  (inputs/'Apple-Live.AAE').write_bytes(b'generated AAE');batch=str(uuid.uuid4());first=prepare(inputs/'Apple-Live.JPG',batch=batch);second=prepare(inputs/'Apple-Live.MOV',batch=batch)
  assert first==second,'Selecting both resources must yield the same batch receipt'
  live=worker(first);again=worker(second);assert live['file_id']==again['file_id']
  with cat.db('one') as c:
   photo=dict(c.execute('SELECT * FROM afiles WHERE id=?',(live['file_id'],)).fetchone());movie=dict(c.execute('SELECT * FROM afiles WHERE id=?',(photo['live_photo_video_id'],)).fetchone());assert photo['media_subtype']=='live_photo' and movie['file_type']==2
  assert sha(Path(live['path']))==hashes['Apple-Live.JPG'] and sha(Path(live['path']).with_suffix('.MOV'))==hashes['Apple-Live.MOV']
  passed('Existing real JPEG/QuickTime pairer confirms Apple Live resources; JPG+MOV selection shares one batch receipt, new IDs and unchanged source/AAE bytes')
  with cat.db('one',True) as c:
   c.execute('UPDATE afiles SET is_favorite=1,comments=?,embeds=? WHERE id=?',('keep source organization',b'generated vector bytes',live['file_id']))
   tag=c.execute("INSERT INTO atags(name) VALUES('source-only tag')").lastrowid;c.execute('INSERT INTO afile_tags(file_id,tag_id) VALUES(?,?)',(live['file_id'],tag));c.execute('UPDATE afiles SET has_tags=1 WHERE id=?',(live['file_id'],))
  copied=worker(prepare(Path(live['path']),operation='copy',policy='keep_both'));assert copied['file_id']!=live['file_id'] and '(1)' in Path(copied['path']).name
  with cat.db('one') as c:
   old=dict(c.execute('SELECT * FROM afiles WHERE id=?',(live['file_id'],)).fetchone());new=dict(c.execute('SELECT * FROM afiles WHERE id=?',(copied['file_id'],)).fetchone());assert old['is_favorite']==1 and old['comments']=='keep source organization' and old['embeds']==b'generated vector bytes';assert new['embeds'] is None and new['live_photo_video_id']!=old['live_photo_video_id'];assert c.execute('SELECT count(*) FROM afile_tags WHERE file_id=?',(live['file_id'],)).fetchone()[0]==1
  passed('Actual native copy within the same folder chooses a complete new family while preserving source IDs, user organization and exact vector bytes')
  export=native/'export';export.mkdir();external=worker(prepare(original,operation='copy',destination=export,folder_id=None));assert external['file_id'] is None and sha(Path(external['path']))==original_bytes and Path(external['path']+'.XMP').is_file()
  with cat.db('one') as c:assert c.execute('SELECT count(*) FROM afiles').fetchone()[0]==5
  passed('The same real native preparation/worker exports complete CJK media resources outside the managed roots without creating catalog records')
  layout=smoke.Layout(work/'http');layout.create();web,*ports=smoke.free_ports(1+len(smoke.SERVICES));http_env=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)));http_env.update(DJANGO_SETTINGS_MODULE='fusion_settings',PHOTO_FUSION_HOST_CONFIG=str(config.resolve()),ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
  app=smoke.App([str(R/'src-tauri/resources/librephotos/librephotos.exe')],layout,http_env);desktop=smoke.Api(f'http://127.0.0.1:{web}');desktop.session.trust_env=False;desktop.session.headers['X-Photo-Fusion-Desktop']=cfg['secret'];phone=smoke.Api(desktop.base_url);phone.session.trust_env=False;app.start(web);smoke.wait_ready(app,desktop)
  account=dict(username='copy_phone',password=secrets.token_urlsafe(20),libraries=['one'],uploadLibrary='one',enabled=True,permissions=dict(upload=True,edit=True,delete=True,share=True));desktop.json('POST','/api/fusion/accounts/',json=account);phone.authenticate(phone.json('POST','/api/auth/token/obtain/',json=account)['access'])
  photos=phone.json('GET','/api/sync/photos/',params=dict(page_size=1000))['items'];local=cat.photos(library_id='one');assert len(photos)==len(local)==3 and {p['id'] for p in photos}=={p['uuid'] for p in local}
  live_photos=[p for p in local if p['live_photo_video_id']];assert len(live_photos)==2
  for p in live_photos:assert len(phone.json('GET','/api/photos/'+p['uuid']+'/')['embedded_media'])==1
  passed('Unchanged actual phone login/photo-sync sees all three copied/imported photos and two Live Photos; companion videos stay out of the timeline')
  before=phone.json('GET','/api/sync/counts/');stop_native();smoke.clean_up(app);ready=start_native();cfg['nativeBridge']=ready['nativeBridge'];save();app=smoke.App([str(R/'src-tauri/resources/librephotos/librephotos.exe')],layout,http_env);app.start(web);smoke.wait_ready(app,desktop);assert phone.json('GET','/api/sync/counts/')['photos']==before['photos'];assert worker(first)['file_id']==live['file_id']
  assert all(sha(retained/name)==h for name,h in hashes.items()) and sha(original)==original_bytes
  passed('Real native and frozen HTTP restarts preserve phone login, native IDs, copy receipts and source bytes without replaying a duplicate import')
  assert not phone.json('GET','/api/file-operations/')['results'],'A phone must not see private desktop copy receipts'
  chinese=next(p for p in cat.photos(library_id='one') if p['id']==value['file_id']);info=phone.json('GET','/api/file-operations/source/',params=dict(photo_id=chinese['uuid']))
  legacy=dict(operation_id='copy-legacy-'+uuid.uuid4().hex,photo_id=chinese['uuid'],operation='rename',base=info['position'],name='手机改名.jpg')
  job=phone.json('POST','/api/file-operations/',json=legacy);deadline=time.monotonic()+40
  while True:
   done=phone.json('GET','/api/file-operations/'+str(job['id'])+'/')
   if done['finished']:break
   assert time.monotonic()<deadline,'Legacy phone rename did not finish';time.sleep(.2)
  assert done['state']=='done',done
  assert sha(target/'手机改名.jpg')==original_bytes and (target/'手机改名.jpg.XMP').is_file() and sha(original)==original_bytes
  assert phone.json('GET','/api/photos/'+chinese['uuid']+'/')['image_path']==['手机改名.jpg']
  fresh=phone.json('GET','/api/file-operations/source/',params=dict(photo_id=chinese['uuid']))
  rejected=dict(legacy,operation_id='reject-copy-'+uuid.uuid4().hex,operation='copy',base=fresh['position']);assert phone.request('POST','/api/file-operations/',json=rejected).status_code in (400,403)
  assert phone.request('POST','/api/file-operations/',json=dict(rejected,native=first)).status_code in (400,403)
  passed('Actual authorized phone CJK rename still preserves photo identity/sidecars and updates detail; private desktop copy dialect and receipts stay inaccessible to the phone')
  report=dict(passed=True,checks=checks,nativeBinary=str(binary),nativeBinarySha256=sha(binary),realNativeCodecs=True,actualBundledPython=True,actualFrozenHttp=True,nativeWindowIpc=False,physicalPhone=False,personalWrites=False,work=str(work),sourceHashes=hashes)
  (W/'native-copy-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8');print('COMPLETE',len(checks),'real native copy/import checks',flush=True)
  if args.keep:
   (W/'qa-private.json').write_text(json.dumps(dict(work=str(work),url=desktop.base_url,manifest=str(config),nonce=cfg['secret'],account=account),indent=2),encoding='utf-8');print('QA HELD until',W/'http.stop',flush=True)
   while not (W/'http.stop').exists():
    assert process.poll() is None
    restart=W/'native-restart.request'
    if restart.exists():
     command=read(restart);identifier=str(uuid.UUID(command['id']));old_pid=process.pid
     stop_native();smoke.clean_up(app);ready=start_native();cfg['nativeBridge']=ready['nativeBridge'];save()
     app=smoke.App([str(R/'src-tauri/resources/librephotos/librephotos.exe')],layout,http_env);app.start(web);smoke.wait_ready(app,desktop)
     (W/'qa-private.json').write_text(json.dumps(dict(work=str(work),url=desktop.base_url,manifest=str(config),nonce=cfg['secret'],account=account),indent=2),encoding='utf-8')
     (W/'native-restart-result.json').write_text(json.dumps(dict(id=identifier,oldPid=old_pid,newPid=process.pid,passed=process.pid!=old_pid)),encoding='utf-8')
     restart.unlink();print('QA native and HTTP restart completed',flush=True)
    time.sleep(.5)
 finally:
  if app is not None:smoke.clean_up(app)
  stop_native();output.close()
if __name__=='__main__':main()
