"""Scoped shared GPS API, real official standalone + real PF SQLite schema."""
from pathlib import Path
import importlib.util,json,os,secrets,sqlite3,sys,time,uuid
ROOT=Path(__file__).resolve().parent.parent
WORK=ROOT/'work/integration-phase5';WORK.mkdir(exist_ok=True)
sys.path.insert(0,str(ROOT/'mobile-client/apps/backend/scripts'));import smoke_standalone as smoke
sys.path.insert(0,str(ROOT/'deployment/librephotos'));from fusion_catalog import Catalog
spec=importlib.util.spec_from_file_location('map_fixture',ROOT/'scripts/test-desktop-host.py');fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
def main():
 work=WORK/('map-'+uuid.uuid4().hex[:8]);lay=smoke.Layout(work);lay.create()
 cfg=dict(secret=secrets.token_hex(32),statePath=str(work/'bridge.sqlite3'),currentLibrary='one',enabled=True,host='127.0.0.1',cachePath=str(work/'thumbs'),ffmpeg=str(ROOT/'src-tauri/resources/ffmpeg/ffmpeg-x86_64-pc-windows-msvc.exe'),libraries=[])
 for lib in ('one','two'):
  originals=lay.library/lib/'originals';originals.mkdir(parents=True);upload=lay.library/lib/'phone/originals';upload.mkdir(parents=True)
  db=work/(lib+'.db');fixture.database(db,originals,upload)
  with sqlite3.connect(db) as c:
   c.execute("UPDATE afiles SET geo_cc='CN',geo_admin1='Guangxi',geo_name='Nanning',gps_latitude=22.82,gps_longitude=108.30 WHERE id IN (1,2)")
   c.execute("UPDATE afiles SET geo_cc='CN',geo_admin1='Guizhou',geo_name='Duyun',gps_latitude=26.26,gps_longitude=107.52 WHERE id=3")
   if lib=='two':c.execute('UPDATE afiles SET gps_latitude=1,gps_longitude=2')
  cfg['libraries'].append(dict(id=lib,name=lib,database=str(db),uploadPath=str(upload),uploadView=str(upload.parent)))
 cfg.update(ownerScan=str(lay.library/'one'),ownerUpload=cfg['libraries'][0]['uploadPath']);manifest=work/'host-private.json'
 save=lambda:manifest.write_text(json.dumps(cfg));save()
 web,*ports=smoke.free_ports(1+len(smoke.SERVICES));env=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)))
 env.update(DJANGO_SETTINGS_MODULE='fusion_settings',PHOTO_FUSION_HOST_CONFIG=str(manifest),ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
 app=smoke.App([str(ROOT/'src-tauri/resources/librephotos/librephotos.exe')],lay,env);desktop=smoke.Api(f'http://127.0.0.1:{web}');desktop.session.headers['X-Photo-Fusion-Desktop']=cfg['secret'];phone=smoke.Api(desktop.base_url)
 cat=Catalog(cfg);checks=[]
 def passed(message):checks.append(message);print('PASS '+message,flush=True)
 try:
  app.start(web);smoke.wait_ready(app,desktop);owner=desktop.json('GET','/api/fusion/desktop/')['user']
  account=dict(username='map_fixture',password=secrets.token_urlsafe(20),libraries=['one'],uploadLibrary='one',enabled=True)
  uid=desktop.json('POST','/api/fusion/accounts/',json=account)['id'];phone.authenticate(phone.json('POST','/api/auth/token/obtain/',json=account)['access'])
  value=phone.json('GET','/api/photos/map/');photos=cat.photos();expected={p['uuid'] for p in photos}
  assert {p['id'] for p in value['results']}==expected and len(expected)==3
  assert len(desktop.json('GET','/api/locclust/'))==2
  assert {p['id'] for p in desktop.json('GET','/api/photos/map/')['results']}==expected
  assert not any('path' in key for p in value['results'] for key in p)
  passed('Desktop/mobile map photos share native GPS and stable photo UUIDs, with no original path exposure')
  denied={p['uuid'] for p in cat.photos({'libraries':'["two"]'})};assert not expected&denied
  cfg['currentLibrary']='two';save();assert {p['id'] for p in desktop.json('GET','/api/photos/map/')['results']}==denied
  assert {p['id'] for p in phone.json('GET','/api/photos/map/')['results']}==expected
  cfg['currentLibrary']='one';save();passed('Desktop library switching and phone grants remain independent; other library GPS cannot leak')
  cat.set_state([photos[0]],'hidden',True);assert len(phone.json('GET','/api/photos/map/')['results'])==2
  cat.set_state([photos[1]],'trashed',True);assert len(phone.json('GET','/api/photos/map/')['results'])==1
  with cat.db('one',True) as c:c.execute('UPDATE afolders SET is_excluded_from_search=1 WHERE id=1')
  assert not phone.json('GET','/api/photos/map/')['results'] and not desktop.json('GET','/api/locclust/')
  with cat.db('one',True) as c:c.execute('UPDATE afolders SET is_excluded_from_search=0 WHERE id=1')
  cat.set_state([photos[0]],'hidden',False);cat.set_state([photos[1]],'trashed',False)
  assert {p['id'] for p in phone.json('GET','/api/photos/map/')['results']}==expected
  passed('Hidden, trashed and native search-excluded photos disappear from both maps; restore retains identities')
  with cat.db('one',True) as c:
   c.execute('UPDATE afiles SET gps_latitude=999 WHERE id=2');c.execute('UPDATE afiles SET gps_latitude=0,gps_longitude=0 WHERE id=1')
  edge=phone.json('GET','/api/photos/map/')['results'];assert len(edge)==2 and any(p['latitude']==p['longitude']==0 for p in edge)
  with cat.db('one',True) as c:c.execute('UPDATE afiles SET gps_latitude=22.82,gps_longitude=108.30 WHERE id IN (1,2)')
  passed('Invalid GPS is filtered while valid zero latitude/longitude are retained')
  places=phone.json('GET','/api/albums/place/list/')['results'];city=next(p for p in places if p['title']=='Nanning')
  members=phone.json('GET',f'/api/albums/place/{city["id"]}/')['results']['grouped_photos']
  grouped={p['id'] for g in members for p in g['items']};assert grouped=={p['id'] for p in value['results'] if p['location']=='Nanning'}
  passed('City photo grid membership equals the corresponding native map location group')
  (WORK/'map-report.json').write_text(json.dumps(dict(passed=True,checks=checks,shapes=dict(map=value),scope='Actual official standalone executable and isolated generated PF databases/files. GPS field validity, authorization and shared IDs verified; no physical device claim.'),indent=2))
  (WORK/'qa.json').write_text(json.dumps(dict(url=desktop.base_url,nonce=cfg['secret'],manifest=str(manifest),userId=owner['id'])))
  print('MAP SERVICE READY',flush=True);end=time.monotonic()+1800
  while time.monotonic()<end and not (WORK/'ui.stop').exists():time.sleep(1)
 finally:smoke.clean_up(app)
if __name__=='__main__':main()
