"""Fresh real Rust scanner/calendar/rules + frozen HTTP time API, generated media.
No personal catalog writes, physical phone, AI inference or GUI E2E claim.
"""
from pathlib import Path
import argparse,datetime as dt,hashlib,io,json,os,re,secrets,sqlite3,subprocess,sys,time,uuid
from PIL import Image
R=Path(__file__).resolve().parents[1];W=R/'work/integration-phase29'
sys.path.insert(0,str(R/'deployment/librephotos'))
from fusion_native import call
from fusion_catalog import Catalog
from fusion_capture_time import day_key,local_time
sys.path.insert(0,str(R/'mobile-client/apps/backend/scripts'));import smoke_standalone as smoke

def text(path):
 b=Path(path).read_bytes();return b.decode('utf-16' if b.startswith((b'\xff\xfe',b'\xfe\xff')) else 'utf-8-sig')
def sha(path):
 with Path(path).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def main():
 parser=argparse.ArgumentParser();parser.add_argument('--binary',type=Path,help='Explicit freshly built Rust test executable; default uses the recorded local build result/log');args=parser.parse_args();W.mkdir(parents=True,exist_ok=True)
 if args.binary is not None:binary=args.binary.resolve()
 else:
  build=json.loads((R/'work/integration-phase29-native-build-result.json').read_text(encoding='utf-8-sig'));assert build['exitCode']==0
  found=re.search(r'Executable unittests.*?\(([^\r\n]+\.exe)\)',text(R/'work/integration-phase29-native-build.log'));assert found;binary=Path(found[1])
 assert binary.exists();work=W/('native-time-'+uuid.uuid4().hex[:8]);work.mkdir()
 native=R/'work/integration-phase17'/('time29-'+uuid.uuid4().hex[:8]);native.mkdir(parents=True)
 spec=work/'native-spec.private.json';spec.write_text(json.dumps(dict(work=str(native.resolve()))),encoding='utf-8')
 env={**os.environ,'FUSION_MEDIA_FIXTURE':str(spec.resolve())};env['PATH']=str(binary.parent.parent)+';'+env['PATH']
 output=(work/'native-process.log').open('wb');process=None;app=None;checks=[]
 def passed(s):checks.append(s);print('PASS',s,flush=True)
 def start_native():
  nonlocal process
  marker=native/'native.stop'
  if marker.exists():marker.unlink()
  ready=native/'native-ready-private.json';old=ready.stat().st_mtime_ns if ready.exists() else 0
  process=subprocess.Popen([str(binary),'t_cloud::media_fixture::shared_media_native_fixture_service','--exact','--ignored','--nocapture','--test-threads=1'],cwd=R/'src-tauri',env=env,stdout=output,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
  end=time.monotonic()+45
  while not ready.exists() or ready.stat().st_mtime_ns<=old:
   assert process.poll() is None,text(work/'native-process.log')[-3000:]
   assert time.monotonic()<end,'Native fixture ready deadline';time.sleep(.1)
  return json.loads(ready.read_text(encoding='utf-8'))
 def stop_native():
  if process is not None and process.poll() is None:(native/'native.stop').write_text('stop',encoding='utf-8');process.wait(timeout=30)
 try:
  ready=start_native();layout=smoke.Layout(work/'http');layout.create()
  cfg=dict(secret=secrets.token_hex(32),statePath=str(work/'host.db'),currentLibrary='one',enabled=True,host='127.0.0.1',cachePath=ready['cachePath'],ffmpeg=str(R/'src-tauri/resources/ffmpeg/ffmpeg-x86_64-pc-windows-msvc.exe'),libraries=ready['libraries'],nativeBridge=ready['nativeBridge'],ownerScan=str(native/'one'),ownerUpload=str(native/'one/upload'))
  config_file=work/'host-private.json'
  def save():config_file.write_text(json.dumps(cfg),encoding='utf-8')
  save();cat=Catalog(cfg);database=Path(ready['libraries'][0]['database']);upload=Path(ready['libraries'][0]['uploadPath'])
  def jpeg(path,wall):
   exif=Image.Exif();exif[36867]=wall;exif[271]='GeneratedClock';Image.new('RGB',(96,80),(55,95,135)).save(path,exif=exif)
  photo_file=upload/'Dated.jpg';jpeg(photo_file,'2024:02:29 00:30:00')
  video_file=upload/'Dated.mp4';subprocess.run([cfg['ffmpeg'],'-v','error','-y','-f','lavfi','-i','color=c=blue:s=64x48:r=2','-t','1','-c:v','libx264','-pix_fmt','yuv420p','-metadata','creation_time=2020-01-02T03:04:05Z',str(video_file)],capture_output=True,check=True,creationflags=subprocess.CREATE_NO_WINDOW)
  def scan(name):return call(cfg,'capture_time_scan',dict(library='one',name=name))
  first=scan(photo_file.name)['file'];video=scan(video_file.name)['file'];pid=first['id'];vid=video['id'];source_photo=first['taken_date'];source_video=video['taken_date'];assert source_photo is not None and source_video is not None
  original={p.name:sha(p) for p in (photo_file,video_file)}
  passed('Fresh generated JPEG EXIF and MP4 creation_time are read by the real production native scanner')
  web,*ports=smoke.free_ports(1+len(smoke.SERVICES));http_env=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)))
  http_env.update(DJANGO_SETTINGS_MODULE='fusion_settings',PHOTO_FUSION_HOST_CONFIG=str(config_file),ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
  app=smoke.App([str(R/'src-tauri/resources/librephotos/librephotos.exe')],layout,http_env);desktop=smoke.Api('http://127.0.0.1:'+str(web));desktop.session.trust_env=False;desktop.session.headers['X-Photo-Fusion-Desktop']=cfg['secret']
  phone=smoke.Api(desktop.base_url);phone.session.trust_env=False;app.start(web);smoke.wait_ready(app,desktop);desktop.json('GET','/api/fusion/desktop/')
  account=dict(username='native_clock_qa',password=secrets.token_urlsafe(20),libraries=['one'],uploadLibrary='one',enabled=True,permissions=dict(upload=False,edit=True,delete=False,share=False));user=desktop.json('POST','/api/fusion/accounts/',json=account);phone.authenticate(phone.json('POST','/api/auth/token/obtain/',json=account)['access'])
  def photo(ident):return cat.photos(only_id=ident)[0]
  def path(ident):return '/api/photos/'+photo(ident)['uuid']+'/capture-time/'
  def edit(ident,wall=None,offset='+00:00'):
   base=phone.json('GET',path(ident));body=dict(operation_id='native-time-'+uuid.uuid4().hex,base_revision=base['revision'],action='reset' if wall is None else 'set')
   if wall is not None:body.update(wall_clock=wall,utc_offset=offset)
   return phone.json('PATCH',path(ident),json=body)
  def snapshot(ident=None,**extra):
   extra.setdefault('smart',dict(sortType=0,sortOrder=0,rules=[dict(id='all-sized',field='size',operator='gte',value=0)]))
   return call(cfg,'capture_time_snapshot',dict(library='one',file_id=ident,**extra))
  def organization():
   with cat.db('one') as c:
    return [tuple(r) for r in c.execute('SELECT id,is_favorite,culling_flag,comments FROM afiles ORDER BY id')],[tuple(r) for r in c.execute('SELECT * FROM afile_tags ORDER BY file_id,tag_id')]
  with cat.db('one',True) as c:
   tag=c.execute("INSERT INTO atags(name) VALUES('Generated clock tag')").lastrowid;c.execute('INSERT INTO afile_tags VALUES(?,?)',(pid,tag));c.execute("UPDATE afiles SET is_favorite=1,culling_flag=1,comments='Preserved user caption',embeds=? WHERE id=?",(b'Generated vector',pid))
  preserved=organization();changed=edit(pid,'2010-01-01T00:00:00');manual=changed['capture_time']['epoch_ms']//1000
  assert snapshot(pid)['file']['taken_date']==manual
  with cat.db('one') as c:assert c.execute('SELECT embeds FROM afiles WHERE id=?',(pid,)).fetchone()[0]==b'Generated vector'
  assert original=={p.name:sha(p) for p in (photo_file,video_file)} and organization()==preserved
  passed('Real HTTP edit writes the native value consumed by scanner/query paths without changing originals, user metadata or vectors')
  # A metadata-only source change is explicit QA input, not an API file write.
  stamp=int(photo_file.stat().st_mtime);jpeg(photo_file,'2025:03:04 01:02:03');os.utime(photo_file,(stamp+5,stamp+5));new_source_hash=sha(photo_file)
  rescanned=scan(photo_file.name);assert rescanned['file']['id']==pid and rescanned['file']['taken_date']==manual and rescanned['scan_status']==2
  observed=phone.json('GET',path(pid));assert observed['manual'] and observed['source_epoch_ms']!=source_photo*1000 and observed['source_epoch_ms']!=manual*1000
  reset=edit(pid);assert reset['photo']['timestamp']==observed['source_epoch_ms'] and not reset['capture_time']['manual'];assert sha(photo_file)==new_source_hash and organization()==preserved
  passed('Actual changed-file desktop rescan preserves manual time and user metadata; reset restores newly scanned EXIF source')
  # A delayed upload-metadata pass initially has no raw EXIF date in the catalog.
  with cat.db('one',True) as c:c.execute('UPDATE afiles SET e_date_time=NULL,taken_date=NULL WHERE id=?',(pid,))
  edit(pid,'2012-01-01T00:00:00');before=phone.json('GET',path(pid));p=photo(pid)
  indexed=call(cfg,'media_index_photo',dict(library='one',file_id=pid,size=p['size'],mtime=p['modified_at']));assert indexed['updated']
  after=phone.json('GET',path(pid));assert after['epoch_ms']==before['epoch_ms'] and after['source_epoch_ms']!=before['epoch_ms'] and after['source_epoch_ms'] is not None
  assert edit(pid)['capture_time']['epoch_ms']==after['source_epoch_ms'];assert sha(photo_file)==new_source_hash
  passed('Actual fill-only upload metadata parser publishes original source separately from retained manual time; reset is correct')
  # Isolate the legacy cached-video path by providing a real generated cache.
  image=io.BytesIO();Image.new('RGB',(8,8),'blue').save(image,format='JPEG')
  with cat.db('one',True) as c:
   c.execute('INSERT OR REPLACE INTO athumbs(file_id,thumb_data,error_code) VALUES(?,?,0)',(vid,image.getvalue()))
   c.execute("UPDATE afiles SET e_date_time='2020-01-02T03:04:05' WHERE id=?",(vid,))
  video_manual=edit(vid,'2013-01-01T00:00:00')['capture_time']['epoch_ms']//1000;cached=scan(video_file.name)
  assert cached['file']['taken_date']==video_manual and cached['scan_status']==0,cached
  video_source=phone.json('GET',path(vid));assert video_source['source_epoch_ms']==source_video*1000
  assert edit(vid)['capture_time']['epoch_ms']==source_video*1000 and sha(video_file)==original[video_file.name]
  passed('Real legacy video cached scan returns restored canonical manual time in memory and reset retains QuickTime source')
  # Query-only unknown native record; not a claim that this is a scanner output.
  unknown_file=upload/'Unknown.jpg';Image.new('RGB',(96,80),'green').save(unknown_file);unknown=scan(unknown_file.name)['file']['id']
  with cat.db('one',True) as c:c.execute('UPDATE afiles SET taken_date=NULL,e_date_time=NULL WHERE id=?',(unknown,))
  edit(pid,'1970-01-01T00:00:00');edit(vid,'1969-12-30T23:59:59')
  all_rows=snapshot();assert sum(r[1] for r in all_rows['days'])==2 and len(all_rows['ids'])==3
  assert set(day for day,count in all_rows['days'])=={day_key(0,cat.capture_zone),day_key(-86401,cat.capture_zone)}
  assert any(row['year']==1970 for row in all_rows['timeline']) and any(row['year']==1969 for row in all_rows['smart_timeline'])
  for ident,seconds in [(pid,0),(vid,-86401)]:
   day=local_time(seconds,cat.capture_zone).date();start=int(dt.datetime.combine(day,dt.time(),tzinfo=cat.capture_zone).timestamp());end=int(dt.datetime.combine(day+dt.timedelta(days=1),dt.time(),tzinfo=cat.capture_zone).timestamp())
   result=snapshot(query=dict(startDate=start,endDate=end),smart=dict(sortType=0,sortOrder=0,rules=[dict(id='date',field='date_taken',operator='between',value=dict(start=start,end=end))]))
   assert result['ids']==[ident] and result['smart_ids']==[ident],result
  passed('Actual native calendar includes epoch0/pre1970, preserves unknown in library, and day/rule filters use real half-open ranges')
  today=local_time(time.time(),cat.capture_zone).date();edit(pid,f'2000-{today.month:02}-{today.day:02}T12:00:00','+08:00')
  assert snapshot(query=dict(startDate=-1,endDate=-1))['ids']==[pid]
  passed('On This Day sentinel remains separate from real negative/zero calendar bounds')
  saved=phone.json('GET',path(pid));stop_native();ready=start_native();cfg['nativeBridge']=ready['nativeBridge'];save()
  assert snapshot(pid)['file']['taken_date']==saved['epoch_ms']//1000 and phone.json('GET',path(pid))['revision']==saved['revision']
  passed('Actual native process exit/restart retains time override/source/revision and catalog identity')
  smoke.clean_up(app);app=smoke.App([str(R/'src-tauri/resources/librephotos/librephotos.exe')],layout,http_env);app.start(web);smoke.wait_ready(app,desktop)
  assert phone.json('GET',path(pid))['revision']==saved['revision']
  passed('Frozen HTTP process restart retains account session and the same native time record')
  report=dict(passed=True,checks=checks,nativeBinary=str(binary),nativeBinarySha256=sha(binary),fixture=str(work),nativeWork=str(native),actualRustScanner=True,actualFrozen311Http=True,actualNativeCalendarAndRules=True,queryOnlyUnknownRow=True,aiInference=False,physicalPhone=False,nativeGuiE2E=False,personalWrites=False)
  (W/'native-capture-time-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8');print('COMPLETE',len(checks),'real native/time HTTP checks',flush=True)
 finally:
  if app is not None:smoke.clean_up(app)
  try:stop_native()
  finally:
   if process is not None and process.poll() is None:process.kill();process.wait(timeout=20)
   output.close()
if __name__=='__main__':main()
