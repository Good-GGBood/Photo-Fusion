"""Actual official service and native SQLite: guarded offline edits, no mocks."""
from pathlib import Path
import concurrent.futures,hashlib,importlib.util,json,os,secrets,sqlite3,sys,time,uuid
import requests
ROOT=Path(__file__).resolve().parent.parent;WORK=ROOT/'work/integration-phase6';WORK.mkdir(exist_ok=True)
sys.path.insert(0,str(ROOT/'mobile-client/apps/backend/scripts'));import smoke_standalone as smoke
sys.path.insert(0,str(ROOT/'deployment/librephotos'));from fusion_catalog import Catalog
spec=importlib.util.spec_from_file_location('sync_fixture',ROOT/'scripts/test-desktop-host.py');fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)

def main():
 work=WORK/('sync-'+uuid.uuid4().hex[:8]);lay=smoke.Layout(work);lay.create()
 cfg=dict(secret=secrets.token_hex(32),statePath=str(work/'bridge.sqlite3'),currentLibrary='one',enabled=True,host='127.0.0.1',cachePath=str(work/'thumbs'),libraries=[])
 for lib in ('one','two'):
  originals=lay.library/lib/'originals';originals.mkdir(parents=True);upload=lay.library/lib/'phone/originals';upload.mkdir(parents=True)
  db=work/(lib+'.db');fixture.database(db,originals,upload)
  cfg['libraries'].append(dict(id=lib,name=lib,database=str(db),uploadPath=str(upload),uploadView=str(upload.parent)))
 cfg.update(ownerScan=str(lay.library/'one'),ownerUpload=cfg['libraries'][0]['uploadPath']);manifest=work/'host-private.json';manifest.write_text(json.dumps(cfg))
 web,*ports=smoke.free_ports(1+len(smoke.SERVICES));env=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)))
 env.update(DJANGO_SETTINGS_MODULE='fusion_settings',PHOTO_FUSION_HOST_CONFIG=str(manifest),ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
 app=smoke.App([str(ROOT/'src-tauri/resources/librephotos/librephotos.exe')],lay,env);desktop=smoke.Api(f'http://127.0.0.1:{web}');desktop.session.headers['X-Photo-Fusion-Desktop']=cfg['secret'];phone=smoke.Api(desktop.base_url)
 cat=Catalog(cfg);checks=[]
 originals={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in lay.library.rglob('*') if p.is_file()}
 def passed(s):checks.append(s);print('PASS '+s,flush=True)
 def caption(p,text,base):return phone.request('POST','/api/photosedit/savecaption/',json=dict(image_hash=p['image_hash'],caption=text,fusion_preconditions=base))
 def current(p):return phone.json('GET','/api/photos/'+p['image_hash']+'/')['captions_json']['user_caption']
 try:
  app.start(web);smoke.wait_ready(app,desktop);desktop.json('GET','/api/fusion/desktop/')
  account=dict(username='sync_fixture',password=secrets.token_urlsafe(20),libraries=['one'],uploadLibrary='one',enabled=True,permissions=dict(upload=True,edit=True,delete=True))
  desktop.json('POST','/api/fusion/accounts/',json=account);phone.authenticate(phone.json('POST','/api/auth/token/obtain/',json=account)['access'])
  photos=cat.photos();a,b,c=photos[:3];h=a['image_hash']
  cat.mutate_photo([a],'comments','computer-new')
  response=caption(a,'phone-offline',{h:''});assert response.status_code==409 and current(a)=='computer-new'
  conflicts=response.json()['conflicts'];assert conflicts[0]['current']=='computer-new' and conflicts[0]['requested']=='phone-offline'
  passed('A stale offline caption is retained as an explicit conflict and cannot overwrite the native desktop edit')
  response=caption(a,'phone-offline',{h:'computer-new'});assert response.status_code==200 and current(a)=='phone-offline'
  revision=cat.revision_stamp();version=cat.photo(h)['version']
  assert caption(a,'phone-offline',{h:'computer-new'}).status_code==200
  assert cat.photo(h)['version']==version and cat.revision_stamp()==revision
  passed('Choosing the phone version rebases against current content; retrying a lost success is idempotent')
  cat.mutate_photo([a],'is_favorite',1)
  assert caption(a,'independent-caption',{h:'phone-offline'}).status_code==200
  assert cat.photo(h)['is_favorite']==1
  passed('Changes to different fields do not conflict or replace each other')
  assert caption(a,'legacy-offline',None).status_code==409 and current(a)=='independent-caption'
  assert caption(a,'independent-caption',None).status_code==200
  passed('An upgraded legacy queue without a base value requires review unless it already matches the computer')
  cat.set_state([a,b],'hidden',False)
  response=phone.request('POST','/api/photosedit/hide/',json=dict(image_hashes=[h,b['image_hash']],hidden=True,fusion_preconditions={h:False}))
  assert response.status_code==409 and not cat.photo(h)['hidden'] and not cat.photo(b['image_hash'])['hidden']
  passed('A bulk precondition failure leaves all members unchanged')
  response=phone.request('POST','/api/photosedit/setdeleted/',json=dict(image_hashes=[h],deleted=True,fusion_preconditions={h:False}));assert response.status_code==200 and cat.photo(h)['trashed']
  with cat.db(a['library'],True) as db:db.execute('UPDATE fusion_photo_state SET trashed_at=1234567 WHERE file_id=?',(a['id'],))
  version=cat.photo(h)['version'];assert phone.request('POST','/api/photosedit/setdeleted/',json=dict(image_hashes=[h],deleted=True,fusion_preconditions={h:False})).status_code==200
  assert cat.photo(h)['trashed_at']==1234567 and cat.photo(h)['version']==version
  assert phone.request('POST','/api/photosedit/setdeleted/',json=dict(image_hashes=[h],deleted=False,fusion_preconditions={h:True})).status_code==200
  passed('Conditional recycle and restore retain native photo identity and original bytes')
  denied=cat.photos({'libraries':'["two"]'})[0]
  response=caption(denied,'probe',None);assert response.status_code==403 and 'conflicts' not in response.json()
  passed('Other-library denial occurs before a conflict can disclose its caption')
  cat.mutate_photo([a],'comments','race-base')
  payload=lambda text:dict(image_hash=h,caption=text,fusion_preconditions={h:'race-base'})
  def race(text):return requests.post(phone.base_url+'/api/photosedit/savecaption/',headers=dict(phone.session.headers),json=payload(text),timeout=30).status_code
  with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:statuses=sorted(pool.map(race,['race-one','race-two']))
  assert statuses==[200,409] and current(a) in ('race-one','race-two')
  passed('Concurrent writers compare and update under the native SQLite write lock; exactly one wins')
  response=caption(a,'bad-type',{h:False});assert response.status_code==400
  account['permissions']['edit']=False;desktop.json('POST','/api/fusion/accounts/',json=account)
  assert caption(a,'denied',None).status_code in (401,403)
  passed('Invalid original values and withdrawn edit permission cannot bypass the guard')
  for path,digest in originals.items():assert Path(path).is_file() and hashlib.sha256(Path(path).read_bytes()).hexdigest()==digest
  passed('Generated original files remain present and byte-identical throughout all mutation tests')
  (WORK/'sync-report.json').write_text(json.dumps(dict(passed=True,checks=checks,scope='Actual bundled official standalone with isolated native schema/generated photos and test accounts. Concurrent HTTP requests and direct native metadata edits; no personal account/photo changes, no device claim.'),indent=2))
  print('SYNC SERVICE CHECKS COMPLETE',flush=True)
 finally:smoke.clean_up(app)
if __name__=='__main__':main()
