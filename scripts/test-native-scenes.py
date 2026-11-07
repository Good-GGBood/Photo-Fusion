"""Real Rust ONNX/scoped SQLite -> frozen3.11 HTTP; optional held QA service.
Three pinned public sample images, no user image/account writes or full GUI claim.
"""
from pathlib import Path
import argparse,hashlib,io,json,math,os,re,secrets,shutil,sqlite3,struct,subprocess,sys,time,uuid
from PIL import Image
R=Path(__file__).resolve().parents[1];W=R/'work/integration-phase30';sys.path.insert(0,str(R/'deployment/librephotos'))
from fusion_native import call
from fusion_catalog import Catalog
import fusion_scenes as scenes
sys.path.insert(0,str(R/'mobile-client/apps/backend/scripts'));import smoke_standalone as smoke
def read(p):return json.loads(Path(p).read_text(encoding='utf-8-sig'))
def text(p):
 b=Path(p).read_bytes();return b.decode('utf-16' if b.startswith((b'\xff\xfe',b'\xfe\xff')) else 'utf-8-sig')
def sha(p):
 with Path(p).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def main():
 parser=argparse.ArgumentParser();parser.add_argument('--keep',action='store_true');parser.add_argument('--binary',type=Path,help='An explicit freshly built native test executable');args=parser.parse_args();W.mkdir(parents=True,exist_ok=True)
 if args.binary:binary=args.binary.resolve()
 else:
  assert read(R/'work/integration-phase30-native-build-result.json')['exitCode']==0
  found=re.search(r'Executable unittests.*?\(([^\r\n]+\.exe)\)',text(R/'work/integration-phase30-native-build.log'));assert found;binary=Path(found[1])
 assert binary.is_file()
 work=W/('native-scenes-'+uuid.uuid4().hex[:8]);work.mkdir();native=work/'native';native.mkdir()
 samples=read(W/'test-images/sources.json')
 for lib,names in [('one',['chelsea','coffee','astronaut']),('two',['chelsea'])]:
  root=native/lib/'upload';root.mkdir(parents=True)
  for name in names:
   source=W/'test-images'/(name+'.png');expected=next(i['sha256'] for i in samples['samples'] if i['name']==name);assert sha(source)==expected;shutil.copy2(source,root/source.name)
 resources=R/'src-tauri/resources/models';model_hashes={p.name:sha(p) for p in resources.iterdir() if p.is_file()}
 originals={str(p):sha(p) for p in native.rglob('*.png')}
 spec=work/'native-spec.private.json';spec.write_text(json.dumps(dict(work=str(native),resources=str(resources))),encoding='utf-8')
 native_env={**os.environ,'FUSION_SCENE_FIXTURE':str(spec)};native_env['PATH']=str(binary.parent.parent)+';'+native_env['PATH']
 output=(work/'native.log').open('wb');process=None;app=None;checks=[]
 def passed(value):checks.append(value);print('PASS',value,flush=True)
 def start_native():
  nonlocal process
  marker=native/'native.stop'
  if marker.exists():marker.unlink()
  ready=native/'native-ready-private.json';previous=ready.stat().st_mtime_ns if ready.exists() else 0
  process=subprocess.Popen([str(binary),'t_cloud::scenes_fixture::shared_scenes_real_native_fixture_service','--exact','--ignored','--nocapture','--test-threads=1'],cwd=R/'src-tauri',env=native_env,stdout=output,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
  until=time.monotonic()+120
  while not ready.exists() or ready.stat().st_mtime_ns<=previous:
   assert process.poll() is None,text(work/'native.log')[-4000:]
   assert time.monotonic()<until,'native real model ready deadline';time.sleep(.1)
  return read(ready)
 def stop_native():
  if process is not None and process.poll() is None:(native/'native.stop').write_text('stop',encoding='utf-8');process.wait(timeout=30)
 try:
  ready=start_native();cfg=dict(secret=secrets.token_hex(32),statePath=str(work/'host.db'),currentLibrary='one',enabled=True,host='127.0.0.1',cachePath=ready['cachePath'],libraries=ready['libraries'],ownerScan=str(native/'one'),ownerUpload=str(native/'one/upload'))
  config_file=work/'host-private.json'
  def save():config_file.write_text(json.dumps(cfg),encoding='utf-8')
  save();cat=Catalog(cfg);database=Path(ready['libraries'][0]['database'])
  # Real sample thumbnails are fixture input. Their rendering/codec pipeline is
  # tested elsewhere; the explicit scene-only RPC harness has no media action.
  for lib in ready['libraries']:
   with cat.db(lib['id'],True) as c:
    for photo in c.execute('SELECT id,name FROM afiles').fetchall():
     output_image=io.BytesIO()
     with Image.open(Path(lib['uploadPath'])/photo['name']) as image:
      image.thumbnail((320,320));image.convert('RGB').save(output_image,format='JPEG',quality=90)
     c.execute('INSERT OR REPLACE INTO athumbs(file_id,thumb_data,error_code) VALUES(?,?,0)',(photo['id'],output_image.getvalue()))
  bridge_cfg={**cfg,'nativeBridge':ready['nativeBridge']}
  with cat.db('one') as c:
   vectors={r['id']:struct.unpack('<'+'f'*(len(r['embeds'])//4),r['embeds']) for r in c.execute('SELECT id,embeds FROM afiles')};names={r['name']:r['id'] for r in c.execute('SELECT id,name FROM afiles')}
   vision_keys={r['id']:hashlib.sha256(r['embeds']+struct.pack('<qq',r['size'],r['modified_at'] if r['modified_at'] is not None else -9223372036854775808)).hexdigest() for r in c.execute('SELECT id,embeds,size,modified_at FROM afiles')}
  assert len(vectors)==3 and len({len(v) for v in vectors.values()})==1
  stamp=scenes.manifest(Catalog(bridge_cfg),['one'])['one'];expected={};reference_scores={}
  for d in scenes.DEFINITIONS:
   query=call(bridge_cfg,'scene_fixture_text',dict(text=d['prompt']))['embedding'];norm=math.sqrt(sum(v*v for v in query));scores={id:sum(a*b for a,b in zip(query,v))/(norm*math.sqrt(sum(x*x for x in v))) for id,v in vectors.items()}
   assert all(abs(score-scenes.SPEC['threshold'])>1e-5 for score in scores.values()),'calibrate exact-boundary sample separately'
   expected[d['number']]={id for id,s in scores.items() if s>scenes.SPEC['threshold']}
   page=call(bridge_cfg,'scene_page',dict(library='one',number=d['number'],stamp=stamp,offset=0,limit=1000));assert {p['id'] for p in page['items']}==expected[d['number']]
   assert all(p['vision_key']==vision_keys[p['id']] for p in page['items'])
   reference_scores[d['id']]={name:round(scores[id],6) for name,id in names.items()}
  assert names['chelsea.png'] in expected[3],reference_scores
  passed('Real pinned vision/text ONNX inference and eight native scene sets agree with independent cosine calculation; CC0 cat is correctly a pet')
  web,*ports=smoke.free_ports(1+len(smoke.SERVICES));layout=smoke.Layout(work/'http');layout.create();http_env=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)))
  http_env.update(DJANGO_SETTINGS_MODULE='fusion_settings',PHOTO_FUSION_HOST_CONFIG=str(config_file),ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
  app=smoke.App([str(R/'src-tauri/resources/librephotos/librephotos.exe')],layout,http_env);desktop=smoke.Api(f'http://127.0.0.1:{web}');desktop.session.trust_env=False;desktop.session.headers['X-Photo-Fusion-Desktop']=cfg['secret'];phone=smoke.Api(desktop.base_url);phone.session.trust_env=False
  app.start(web);smoke.wait_ready(app,desktop)
  account=dict(username='scene_phone_qa',password=secrets.token_urlsafe(20),libraries=['one'],uploadLibrary='one',enabled=True,permissions=dict(upload=False,edit=False,delete=False,share=False));user=desktop.json('POST','/api/fusion/accounts/',json=account);phone.authenticate(phone.json('POST','/api/auth/token/obtain/',json=account)['access'])
  cold=phone.json('GET','/api/albums/thing/list/');assert len(cold['results'])==8 and all(a['photo_count']==0 for a in cold['results'])
  assert len(phone.json('GET','/api/sync/photos/')['items'])==3 and phone.json('GET','/api/sync/counts/')['thing_albums']==8
  passed('Cold unbound/missing AI bridge leaves original phone login, photo sync, scene seed and counts usable without any inference')
  cfg['nativeBridge']=ready['nativeBridge'];save();bridge_cfg=cfg
  def wait_classified():
   until=time.monotonic()+120
   while True:
    state=phone.json('GET','/api/scenes/status/')['libraries'][0]
    if (state.get('job') or {}).get('state')=='done' and state.get('stamp')==scenes.manifest(Catalog(cfg),['one'])['one']:return state
    assert time.monotonic()<until,state;time.sleep(.3)
  wait_classified();rows=phone.json('GET','/api/albums/thing/list/')['results'];wires={a['source_id']:a['id'] for a in rows}
  for d in scenes.DEFINITIONS:
   row=next(a for a in rows if a['source_id']==d['id']);assert row['photo_count']==len(expected[d['number']])
   detail=phone.json('GET',f"/api/albums/thing/{row['id']}/")['results'];actual={p['id'] for g in detail['grouped_photos'] for p in g['items']}
   assert actual=={p['uuid'] for p in cat.photos() if p['id'] in expected[d['number']]}
  before_feed=phone.json('GET','/api/sync/albums/thing/');assert len(before_feed['items'])==8;assert phone.request('POST','/api/scenes/refresh/',json={}).status_code==403
  passed('Automatic durable classification publishes the same eight complete scene memberships through actual HTTP and the unchanged phone thing seed/delta contracts')
  cfg['currentLibrary']='two';save();other=desktop.json('GET','/api/albums/thing/list/')['results'];assert all(a['id'] not in wires.values() for a in other)
  assert phone.request('GET',f"/api/albums/thing/{other[0]['id']}/").status_code==403
  cfg['currentLibrary']='one';save();assert phone.request('PATCH',f"/api/albums/thing/{wires['pets']}/",json=dict(title='illegal')).status_code==405
  passed('Library-specific stable scene identities, unauthorized detail rejection and read-only automatic labels keep manual tags separate')
  pet_id=names['chelsea.png'];pet_path=f"/api/albums/thing/{wires['pets']}/"
  with cat.db('one',True) as c:c.execute('INSERT INTO fusion_photo_state(file_id,hidden) VALUES(?,1)',(pet_id,))
  assert all(p['id']!=next(p['uuid'] for p in cat.photos(None,True) if p['id']==pet_id) for g in phone.json('GET',pet_path)['results']['grouped_photos'] for p in g['items'])
  delta=phone.json('GET','/api/sync/albums/thing/',params=dict(cursor=before_feed['next_cursor']));assert delta['items']
  with cat.db('one',True) as c:c.execute('UPDATE fusion_photo_state SET hidden=0 WHERE file_id=?',(pet_id,))
  wait_classified();assert next(a for a in phone.json('GET','/api/albums/thing/list/')['results'] if a['source_id']=='pets')['photo_count']==len(expected[3])
  passed('Native visibility changes immediately remove stale cache members/covers, propagate a real delta and automatically republish restored photos')
  # Stress native transport pagination with catalog clones of one real image vector.
  with cat.db('one',True) as c:
   source=c.execute('SELECT * FROM afiles WHERE id=?',(pet_id,)).fetchone();columns=[key for key in source.keys() if key not in ('id','name')]
   for id in range(100000,101002):c.execute('INSERT INTO afiles(id,name,'+','.join(columns)+') VALUES ('+','.join('?' for _ in range(len(columns)+2))+')',(id,f'qa-scene-clone-{id}.png',*[source[key] for key in columns]))
  stress=scenes.manifest(Catalog(cfg),['one'])['one'];first=call(cfg,'scene_page',dict(library='one',number=3,stamp=stress,offset=0,limit=1000));second=call(cfg,'scene_page',dict(library='one',number=3,stamp=stress,offset=1000,limit=1000));assert len(first['items'])==1000 and len(second['items'])==first['count']-1000;assert not ({p['id'] for p in first['items']}&{p['id'] for p in second['items']})
  wait_classified();assert next(a for a in phone.json('GET','/api/albums/thing/list/')['results'] if a['source_id']=='pets')['photo_count']==first['count']
  with cat.db('one',True) as c:c.execute("DELETE FROM afiles WHERE id>=100000 AND id<101002 AND name LIKE 'qa-scene-clone-%'")
  wait_classified();passed('Native bounded1000-item pages and atomic background publication retain every match beyond1000; SQL vector clones are transport stress, not1002 distinct AI inferences')
  with cat.db('one',True) as c:
   columns=[key for key in source.keys() if key not in ('id','name','embeds')]
   for id,blob in [(110000,b'\0'*len(source['embeds'])),(110001,struct.pack('<f',float('nan'))*(len(source['embeds'])//4)),(110002,b'bad')]:
    c.execute('INSERT INTO afiles(id,name,embeds,'+','.join(columns)+') VALUES ('+','.join('?' for _ in range(len(columns)+3))+')',(id,f'qa-scene-invalid-{id}.png',blob,*[source[key] for key in columns]))
  stamp=scenes.manifest(Catalog(cfg),['one'])['one'];valid=call(cfg,'scene_page',dict(library='one',number=3,stamp=stamp,offset=0,limit=1000));assert {p['id'] for p in valid['items']}==expected[3]
  with cat.db('one',True) as c:c.execute("DELETE FROM afiles WHERE id>=110000 AND id<110003 AND name LIKE 'qa-scene-invalid-%'")
  wait_classified();passed('Real native scene ranking ignores zero, non-finite and malformed vector blobs; Rust/Python visual fingerprints agree independently')
  stop_native();assert phone.json('GET','/api/sync/counts/')['photos']==3 and len(phone.json('GET','/api/sync/photos/')['items'])==3 and len(phone.json('GET','/api/albums/thing/list/')['results'])==8
  passed('Actual native inference process stopped while cached scene browsing and ordinary phone photo/count synchronization remain available')
  ready=start_native();cfg['nativeBridge']=ready['nativeBridge'];save();desktop.json('POST','/api/scenes/refresh/',json={});wait_classified()
  stable=phone.json('GET','/api/albums/thing/list/');smoke.clean_up(app);app=smoke.App([str(R/'src-tauri/resources/librephotos/librephotos.exe')],layout,http_env);app.start(web);smoke.wait_ready(app,desktop)
  assert phone.json('GET','/api/albums/thing/list/')==stable
  for path,h in originals.items():assert sha(Path(path))==h
  assert {p.name:sha(p) for p in resources.iterdir() if p.is_file()}==model_hashes
  passed('Real native and frozenHTTP restarts preserve existing login, scene ids and results; source image and model bytes remain unchanged')
  responses=dict(list=stable,detail=phone.json('GET',pet_path),sync=phone.json('GET','/api/sync/albums/thing/'),counts=phone.json('GET','/api/sync/counts/'))
  (W/'scene-api-responses.json').write_text(json.dumps(responses,ensure_ascii=False,indent=2),encoding='utf-8')
  (W/'scene-native-report.json').write_text(json.dumps(dict(passed=True,checks=checks,nativeBinary=str(binary),nativeBinarySha256=sha(binary),actualNativeModelInference=True,publicSamples=samples,referenceScores=reference_scores,nativeGuiE2E=False,physicalPhone=False,personalWrites=False),indent=2),encoding='utf-8')
  owner=desktop.json('GET','/api/fusion/desktop/')['user']
  (W/'qa-private.json').write_text(json.dumps(dict(work=str(work),manifest=str(config_file),url=desktop.base_url,nonce=cfg['secret'],userId=owner['id'],account=account),indent=2),encoding='utf-8')
  print('COMPLETE',len(checks),'real native scenes checks',flush=True)
  if args.keep:
   print('QA SERVICE HELD for actual component/emulator checks; stop via integration-phase30/http.stop',flush=True);until=time.monotonic()+10800
   while time.monotonic()<until and not (W/'http.stop').exists():
    assert process.poll() is None and app.running(),'QA process stopped';time.sleep(.5)
 finally:
  if app is not None:smoke.clean_up(app)
  stop_native();output.close()
if __name__=='__main__':main()
