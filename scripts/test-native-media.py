"""Real native scanner/codecs + actual pinned standalone upload/HTTP service.
Uses only generated/private QA catalogs and test samples retained under work/.
No Tauri window, ML inference, real phone export or full native GUI E2E claim.
"""
from pathlib import Path
import datetime,hashlib,io,json,os,re,secrets,socket,sqlite3,struct,subprocess,sys,time,uuid
from PIL import Image
R=Path(__file__).resolve().parents[1];W=R/'work/integration-phase17';sys.path.insert(0,str(R/'deployment/librephotos'));sys.path.insert(0,str(R/'mobile-client/apps/backend/scripts'))
import smoke_standalone as smoke
from fusion_catalog import Catalog
from fusion_native import call,NativeUnavailable
import fusion_media_jobs

def main():
 build=json.loads((R/'work/integration-phase17-native-build-result.json').read_text(encoding='utf-8-sig'));assert build['exitCode']==0
 log=(R/'work/integration-phase17-native-build.log').read_text(encoding='utf-8-sig')
 matched=re.search(r'Executable unittests.*?\(([^\r\n]+\.exe)\)',log);assert matched,'fresh native test binary path required';binary=Path(matched[1])
 work=W/('native-http-'+uuid.uuid4().hex[:8]);work.mkdir();native=work/'native';native.mkdir();spec=work/'native-spec.json';spec.write_text(json.dumps({'work':str(native.resolve())}),encoding='utf-8')
 env=os.environ.copy();env['FUSION_MEDIA_FIXTURE']=str(spec.resolve());env['PATH']=str(binary.parent.parent)+';'+env['PATH'];output=(work/'native-process.log').open('wb');process=None;app=None;checks=[]
 def passed(s):checks.append(s);print('PASS '+s,flush=True)
 def start_native():
  nonlocal process
  marker=native/'native.stop'
  if marker.exists():marker.unlink()
  ready=native/'native-ready-private.json';old=ready.stat().st_mtime_ns if ready.exists() else 0
  process=subprocess.Popen([str(binary),'t_cloud::media_fixture::shared_media_native_fixture_service','--exact','--ignored','--nocapture','--test-threads=1'],cwd=R/'src-tauri',env=env,stdout=output,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
  deadline=time.monotonic()+45
  while not ready.exists() or ready.stat().st_mtime_ns<=old:
   assert process.poll() is None,'Native fixture exited: '+(work/'native-process.log').read_text(encoding='utf-8',errors='replace')[-4000:]
   assert time.monotonic()<deadline,'Native fixture did not publish a fresh ready manifest';time.sleep(.1)
  return json.loads(ready.read_text(encoding='utf-8'))
 def stop_native():
  if process is not None and process.poll() is None:(native/'native.stop').write_text('stop',encoding='utf-8');process.wait(timeout=30)
 try:
  ready=start_native()
  # Real TCP framing must tolerate fragmented headers and payloads.
  packet=json.dumps(dict(token=ready['nativeBridge']['token'],action='media_preview',payload=dict(library='one',file_id=999999,size=1,mtime=1))).encode()
  with socket.create_connection(('127.0.0.1',ready['nativeBridge']['port']),timeout=8) as connection:
   connection.settimeout(8);connection.setsockopt(socket.IPPROTO_TCP,socket.TCP_NODELAY,1);header=struct.pack('!I',len(packet));connection.sendall(header[:2]);time.sleep(.1);connection.sendall(header[2:]);time.sleep(.1)
   for start in range(0,len(packet),19):connection.sendall(packet[start:start+19]);time.sleep(.01)
   def receive(n):
    value=bytearray()
    while len(value)<n:
     chunk=connection.recv(n-len(value));assert chunk;value.extend(chunk)
    return value
   reply=json.loads(receive(struct.unpack('!I',receive(4))[0]));assert reply['ok'] and reply['value'].get('error')
  passed('Actual authenticated native QA transport survives fragmented headers and payloads')
  layout=smoke.Layout(work/'service');layout.create();ffmpeg=R/'src-tauri/resources/ffmpeg/ffmpeg-x86_64-pc-windows-msvc.exe'
  cfg=dict(secret=secrets.token_hex(32),statePath=str(work/'host.db'),currentLibrary='one',enabled=True,host='127.0.0.1',cachePath=ready['cachePath'],ffmpeg=str(ffmpeg),libraries=ready['libraries'],nativeBridge=ready['nativeBridge'],ownerScan=str(native/'one'),ownerUpload=str(native/'one/upload'))
  for lib in cfg['libraries']:
   lib['uploadView']=lib['uploadPath'];(Path(lib['uploadPath'])/'originals').mkdir(exist_ok=True)
  manifest=work/'host-private.json'
  def save():manifest.write_text(json.dumps(cfg),encoding='utf-8')
  save();web,*ports=smoke.free_ports(1+len(smoke.SERVICES));service_env=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)));service_env.update(DJANGO_SETTINGS_MODULE='fusion_settings',PHOTO_FUSION_HOST_CONFIG=str(manifest),ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
  def new_app():return smoke.App([str(R/'src-tauri/resources/librephotos/librephotos.exe')],layout,service_env)
  app=new_app();desktop=smoke.Api(f'http://127.0.0.1:{web}');desktop.session.trust_env=False;desktop.session.headers['X-Photo-Fusion-Desktop']=cfg['secret'];phone=smoke.Api(desktop.base_url);phone.session.trust_env=False;cat=Catalog(cfg)
  app.start(web);smoke.wait_ready(app,desktop);desktop.json('GET','/api/fusion/desktop/')
  account=dict(username='media_phone',password=secrets.token_urlsafe(20),libraries=['one'],uploadLibrary='one',enabled=True);desktop.json('POST','/api/fusion/accounts/',json=account);phone.authenticate(phone.json('POST','/api/auth/token/obtain/',json=account)['access'])
  assert phone.request('POST','/api/fusion-media/repair/',json={}).status_code==403;passed('Real phone authentication works and desktop media-repair management is denied to the phone')
  reproduction=json.loads((W/'upload-media-reproduction.json').read_text(encoding='utf-8'));inputs=Path(reproduction['fixture'])/'upload';payloads={p.name:p.read_bytes() for p in inputs.iterdir() if p.is_file()}
  def upload(name,data,mime='application/octet-stream'):
   md5=hashlib.md5(data).hexdigest();part=phone.json('POST','/api/upload/',data={'offset':'0','md5':md5},files={'file':(name,data,mime)},headers={'Content-Range':f'bytes 0-{len(data)-1}/{len(data)}'})
   return phone.json('POST','/api/upload/complete/',data={'upload_id':part['upload_id'],'md5':md5,'filename':name,'device_created_at':'2025-09-16T12:04:25Z','device_tz_offset':'0'})
  def raw(name,lib='one'):
   with cat.db(lib) as c:
    row=c.execute('SELECT a.*,f.path folder_path FROM afiles a JOIN afolders f ON f.id=a.folder_id WHERE a.name=?',(name,)).fetchone();assert row is not None,(name,[r[0] for r in c.execute('SELECT name FROM afiles')]);return dict(row)
  def payload(row,lib='one'):return dict(library=lib,file_id=row['id'],size=row['size'],mtime=row['modified_at'])
  def wait_metadata():
   deadline=time.monotonic()+100
   while True:
    with cat.state() as c:rows=[dict(r) for r in c.execute("SELECT * FROM analysis_jobs WHERE kind='media_metadata' ORDER BY id")]
    if rows and not any(r['state'] in ('pending','running') for r in rows):return rows
    assert time.monotonic()<deadline,[(r['state'],r['cursor'],r['last_error']) for r in rows];time.sleep(.2)
  upload('Android-Motion.jpg',payloads['Android-Motion.jpg'],'image/jpeg');rows=wait_metadata();assert not any(r['state']=='failed' for r in rows),rows
  android=raw('Android-Motion.jpg');assert android['motion_photo_offset']==reproduction['expectedAndroidVideoOffset'] and android['media_subtype']=='motion_photo'
  p=cat.photos(only_id=android['id'])[0];detail=phone.json('GET','/api/photos/'+p['uuid']+'/');assert len(detail['embedded_media'])==1 and android['taken_date']==int(datetime.datetime(2025,9,16,12,4,25).timestamp())
  live=phone.request('GET','/media/embedded_media/'+detail['embedded_media'][0]['id'],headers={'Range':'bytes=7-110'});original=payloads['Android-Motion.jpg'][android['motion_photo_offset']:];assert live.status_code==206 and live.content==original[7:111],dict(status=live.status_code,contentRange=live.headers.get('Content-Range'),contentType=live.headers.get('Content-Type'),receivedBytes=len(live.content),expectedOffset=android['motion_photo_offset'],message=live.text[:250] if live.status_code>=400 else '')
  assert (Path(android['folder_path'])/android['name']).read_bytes()==payloads['Android-Motion.jpg'];passed('Actual JPEG upload is detected by the existing native Motion Photo parser; exact embedded MP4 Range and capture time are retained')
  upload('Apple-Live.MOV',payloads['Apple-Live.MOV'],'video/quicktime');wait_metadata();video=raw('Apple-Live.MOV');assert video['content_identifier']
  before=phone.json('GET','/api/sync/photos/');cursor=before['next_cursor'];video_uuid=cat.photos(only_id=video['id'])[0]['uuid']
  upload('Apple-Live.JPG',payloads['Apple-Live.JPG'],'image/jpeg');rows=wait_metadata();image=raw('Apple-Live.JPG');assert image['media_subtype']=='live_photo' and image['live_photo_video_id']==video['id'];assert not cat.photos(only_id=video['id'])
  primary=cat.photos(only_id=image['id'])[0];detail=phone.json('GET','/api/photos/'+primary['uuid']+'/');assert len(detail['embedded_media'])==1
  response=phone.request('GET','/media/embedded_media/'+detail['embedded_media'][0]['id'],headers={'Range':'bytes=9-119'});assert response.status_code==206 and response.content==payloads['Apple-Live.MOV'][9:120]
  delta=phone.json('GET','/api/sync/photos/',params={'cursor':cursor});assert any(t==video_uuid or isinstance(t,dict) and t.get('id')==video_uuid for t in delta['tombstones']),delta
  passed('MOV-first Apple upload is natively confirmed and paired; only the image stays on the timeline and sync removes the old separate video')
  # Same real pipeline in the opposite arrival order, with a new per-pair identifier.
  second_image=payloads['Apple-Live.JPG'].replace(b'A0123456-B012-C012-D012-E01234567890',b'B0123456-B012-C012-D012-E01234567890')
  second_video=payloads['Apple-Live.MOV'].replace(b'A0123456-B012-C012-D012-E01234567890',b'B0123456-B012-C012-D012-E01234567890')
  upload('Second-Live.JPG',second_image,'image/jpeg');wait_metadata();assert raw('Second-Live.JPG')['live_photo_video_id'] is None
  upload('Second-Live.MOV',second_video,'video/quicktime');wait_metadata();second=raw('Second-Live.JPG');assert second['live_photo_video_id']==raw('Second-Live.MOV')['id'];passed('Image-first arrival is also paired after the later MOV without replacing the primary photo identity')
  # Preserve existing user organization and index bytes during an explicit repair.
  with cat.db('one',True) as c:
   c.execute("UPDATE afiles SET is_favorite=1,rating=4,culling_flag=1,rotate=90,comments='Keep generated user metadata',embeds=? WHERE id=?",(struct.pack('<fff',1.,2.,3.),image['id']))
   tag=c.execute("INSERT INTO atags(name) VALUES('Generated preserved tag')").lastrowid;c.execute('INSERT INTO afile_tags(file_id,tag_id) VALUES(?,?)',(image['id'],tag))
  def organization():
   with cat.db('one') as c:return (c.execute('SELECT id,is_favorite,rating,culling_flag,rotate,comments,hex(embeds) FROM afiles WHERE id=?',(image['id'],)).fetchone(),c.execute('SELECT file_id,tag_id FROM afile_tags WHERE file_id=?',(image['id'],)).fetchall())
  preserved=organization();ack=desktop.json('POST','/api/fusion-media/repair/',json={});assert ack['job_id'];wait_metadata();assert organization()==preserved and raw('Apple-Live.JPG')['id']==image['id'];passed('Explicit repair keeps primary identity, favorite, rating, picks, rotation, comments, tags and exact synthetic vector bytes')
  altered=call(cfg,'media_index_photo',{**payload(image),'mtime':image['modified_at']+1});assert altered.get('error');bad=dict(cfg,nativeBridge={**cfg['nativeBridge'],'token':'wrong-fixture-token'})
  try:call(bad,'media_index_photo',payload(image));raise AssertionError('Wrong bridge secret accepted')
  except NativeUnavailable:pass
  passed('Wrong photo fingerprints and native bridge credentials are rejected before applying metadata')
  # A matching identifier alone must not attach an unrelated filename.
  unrelated=payloads['Apple-Live.JPG']+b'Generated unrelated JPEG fixture'
  upload('Unrelated-Live.JPG',unrelated,'image/jpeg');wait_metadata();assert raw('Unrelated-Live.JPG')['live_photo_video_id'] is None
  mismatch_image=second_image.replace(b'B0123456-B012-C012-D012-E01234567890',b'C0123456-B012-C012-D012-E01234567890')
  mismatch_video=second_video.replace(b'B0123456-B012-C012-D012-E01234567890',b'D0123456-B012-C012-D012-E01234567890')
  upload('Mismatch-Live.JPG',mismatch_image,'image/jpeg');wait_metadata();upload('Mismatch-Live.MOV',mismatch_video,'video/quicktime');wait_metadata();assert raw('Mismatch-Live.JPG')['live_photo_video_id'] is None
  passed('Identifier-only cross-filename matches and mismatched same-filename identifiers do not create false Live Photos')
  # Configured library roots and versions are checked independently of the desktop current library.
  outside=work/'protected-originals';outside.mkdir();file=outside/'Protected.jpg';file.write_bytes(payloads['Apple-Live.JPG']);stamp=int(file.stat().st_mtime)
  with cat.db('one',True) as c:
   album=c.execute("INSERT INTO albums(name,path,file_types,excluded_folders) VALUES('Protected fixture',?,7,'[]')",(str(outside.resolve()),)).lastrowid
   folder=c.execute('INSERT INTO afolders(album_id,name,path) VALUES(?,?,?)',(album,outside.name,str(outside.resolve()))).lastrowid
   file_id=c.execute('INSERT INTO afiles(folder_id,name,size,file_type,modified_at,created_at) VALUES(?,?,?,1,?,?)',(folder,file.name,file.stat().st_size,stamp,stamp)).lastrowid
   protected=c.execute('SELECT * FROM afiles WHERE id=?',(file_id,)).fetchone()
  denied=call(cfg,'media_index_photo',dict(library='one',file_id=file_id,size=file.stat().st_size,mtime=stamp));assert denied.get('error')
  with cat.db('one') as c:assert c.execute('SELECT * FROM afiles WHERE id=?',(file_id,)).fetchone()==protected
  passed('Even an in-catalog original outside the approved upload root is refused and its row is unchanged')
  # Camera samples are private noncommercial QA inputs under work, never bundled.
  samples=json.loads((W/'public-samples-report.json').read_text(encoding='utf-8'));decoded=[]
  for sample in samples:
   suffix=Path(sample['local']).suffix.lower()
   if suffix not in ('.heic','.cr2','.kdc'):continue
   name={'.heic':'Real-HEIC.heic','.cr2':'Real-Canon.CR2','.kdc':'Real-Kodak.KDC'}[suffix];data=Path(sample['local']).read_bytes();assert hashlib.sha256(data).hexdigest()==sample['sha256'];upload(name,data);rows=wait_metadata();r=raw(name);assert all(v['state']=='done' for v in rows),[(v['state'],v['errors']) for v in rows]
   assert r['width']>0 and r['height']>0,(name,r['width'],r['height'],[(v['state'],v['errors']) for v in rows])
   p=cat.photos(only_id=r['id'])[0];preview_detail=phone.json('GET','/api/photos/'+p['uuid']+'/');preview=phone.request('GET',preview_detail['big_thumbnail_url']);assert preview.status_code==200,(name,preview.status_code,preview.text[:300])
   with Image.open(io.BytesIO(preview.content)) as im:im.load();assert im.width>0 and im.height>0;dimensions=im.size
   assert (Path(r['folder_path'])/r['name']).read_bytes()==data;decoded.append(dict(name=name,kind=r['file_type'],nativeDimensions=[r['width'],r['height']],decodedPreview=list(dimensions),originalSha256=sample['sha256']))
  assert len(decoded)==3;passed('Actual uploaded Canon CR2, Kodak KDC and HEIC samples receive native metadata and genuinely decoded HTTP image previews; original bytes are exact')
  cfg['currentLibrary']='two';save();second_account=dict(account,username='media_other_library',password=secrets.token_urlsafe(20),libraries=['two'],uploadLibrary='two');desktop.json('POST','/api/fusion/accounts/',json=second_account)
  second_phone=smoke.Api(desktop.base_url);second_phone.session.trust_env=False;second_phone.authenticate(second_phone.json('POST','/api/auth/token/obtain/',json=second_account)['access']);original_phone=phone;phone=second_phone
  try:upload('Private-Other.JPG',payloads['Apple-Live.JPG']+b'Generated other library fixture','image/jpeg')
  finally:phone=original_phone
  wait_metadata();private=raw('Private-Other.JPG','two');assert private['width']>0 and private['height']>0
  private_photo=cat.photos(library_id='two',only_id=private['id'])[0];assert phone.request('GET','/api/photos/'+private_photo['uuid']+'/').status_code==403
  cfg['currentLibrary']='one';save();passed('Media work indexes a different configured library without switching native current state, and another phone grant cannot read it')
  # Replaying a complete upload must not create another native file.
  with cat.db('one') as c:count=c.execute('SELECT COUNT(*) FROM afiles').fetchone()[0]
  upload('Apple-Live.JPG',payloads['Apple-Live.JPG'],'image/jpeg');wait_metadata()
  with cat.db('one') as c:assert c.execute('SELECT COUNT(*) FROM afiles').fetchone()[0]==count
  passed('A repeated completed upload does not duplicate native rows or logical live photos')
  # Stop the real native test process, upload, then restore it with a new token/port.
  stop_native();offline=payloads['Android-Motion.jpg'].replace(b'GCamera:MicroVideo="1"',b'GCamera:MicroVideo="1" Fixture="offline"');extra=len(offline)-len(payloads['Android-Motion.jpg']);offline=offline[:4]+(int.from_bytes(offline[4:6],'big')+extra).to_bytes(2,'big')+offline[6:];upload('Offline-Motion.jpg',offline,'image/jpeg');deadline=time.monotonic()+20
  while True:
   with cat.state() as c:pending=c.execute("SELECT * FROM analysis_jobs WHERE kind='media_metadata' AND state='pending' ORDER BY id DESC LIMIT 1").fetchone()
   if pending and pending['last_error']:break
   assert time.monotonic()<deadline,'Missing durable wait state';time.sleep(.2)
  assert pending['cursor']==0 and pending['errors']=='[]';ready=start_native();cfg['nativeBridge']=ready['nativeBridge'];save();rows=wait_metadata();assert raw('Offline-Motion.jpg')['media_subtype']=='motion_photo';passed('Real native-process loss leaves a durable pending cursor; a new native port/token resumes the same queued media work')
  smoke.clean_up(app);app=new_app();app.start(web);smoke.wait_ready(app,desktop);assert phone.json('GET','/api/photos/'+primary['uuid']+'/')['embedded_media'];assert organization()==preserved;passed('Actual standalone-service restart retains phone login, native live associations and user metadata')
  for p in inputs.iterdir():assert hashlib.sha256(p.read_bytes()).hexdigest()==hashlib.sha256(payloads[p.name]).hexdigest()
  report=dict(passed=True,checks=checks,decoded=decoded,fixture=str(work),nativeBinary=str(binary),nativeBinarySha256=hashlib.file_digest(binary.open('rb'),'sha256').hexdigest(),scope='Real production Rust parser/pairing/codecs via authenticated bounded QA TCP helper + pinned standalone HTTP, generated JPEG/H264/QuickTime and private upstream camera samples. No GUI/Tauri window E2E, AI inference, physical-phone Live export or all camera-format claim.')
  (W/'native-media-http-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8');print('COMPLETE',len(checks),'real native/HTTP media checks',flush=True)
 finally:
  if app is not None:smoke.clean_up(app)
  try:stop_native()
  finally:
   if process is not None and process.poll() is None:process.kill();process.wait(timeout=20)
   output.close()

if __name__=='__main__':main()
