"""Actual embedded Motion Photo copy against the held native-copy fixture."""
from pathlib import Path
import hashlib,json,os,shutil,subprocess,sys
import requests
R=Path(__file__).resolve().parents[1];W=R/'work'/os.environ.get('FUSION_TEST_PHASE','integration-phase31');q=json.loads((W/'qa-private.json').read_text());assert q['work']==json.loads((W/'native-copy-report.json').read_text(encoding='utf-8-sig'))['work'],'Wait for the current held QA handshake';cfg=json.loads(Path(q['manifest']).read_text())
assert Path(q['work']).resolve().is_relative_to(W.resolve())
sys.path.insert(0,str(R/'deployment/librephotos'));from fusion_native import call
from fusion_catalog import Catalog
def sha(p):
 with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
target=Path(cfg['libraries'][0]['uploadPath']);native=target.parents[1];assert native.resolve().is_relative_to((R/'work/integration-phase17').resolve())
inputs=native/'motion-input';inputs.mkdir();repro=json.loads((R/'work/integration-phase17/upload-media-reproduction.json').read_text());retained=Path(repro['fixture'])/'upload/Android-Motion.jpg';assert retained.resolve().is_relative_to((R/'work').resolve());original_sha=sha(retained);source=inputs/retained.name;shutil.copy2(retained,source)
cat=Catalog(cfg)
with cat.db('one') as c:folder=c.execute('SELECT id FROM afolders WHERE path=?',(str(target),)).fetchone()[0]
spec=call(cfg,'copy_prepare',dict(source=str(source),target=str(target),folder=folder,operation='import',policy='keep_both'))
meta=spec['resources'][0]['metadata'];assert meta['media_subtype']=='motion_photo' and meta['motion_photo_offset']==repro['expectedAndroidVideoOffset']
worker=subprocess.run([str(R/'src-tauri/resources/mobile/python/python.exe'),'-B',str(R/'src-tauri/resources/librephotos/fusion_local_files.py')],input=json.dumps(dict(config=cfg,request=spec)).encode(),capture_output=True,check=True,creationflags=subprocess.CREATE_NO_WINDOW)
reply=json.loads(worker.stdout);assert reply['ok'],reply;value=reply['value'];assert sha(Path(value['path']))==original_sha==sha(source)==sha(retained)
photo=cat.photos(only_id=value['file_id'],library_id='one')[0];assert photo['motion_photo_offset']==meta['motion_photo_offset'] and photo['media_subtype']=='motion_photo'
phone=requests.Session();phone.trust_env=False;r=phone.post(q['url']+'/api/auth/token/obtain/',json=q['account'],timeout=30);r.raise_for_status();phone.headers['Authorization']='Bearer '+r.json()['access']
r=phone.get(q['url']+'/api/photos/'+photo['uuid']+'/',timeout=30);r.raise_for_status();embedded=r.json()['embedded_media'];assert len(embedded)==1
clip=phone.get(q['url']+'/media/embedded_media/'+embedded[0]['id'],headers={'Range':'bytes=7-110'},timeout=30);expected=source.read_bytes()[meta['motion_photo_offset']+7:meta['motion_photo_offset']+111];assert clip.status_code==206 and clip.content==expected,(clip.status_code,clip.text[:150] if clip.status_code>=400 else len(clip.content))
r=phone.get(q['url']+'/api/sync/counts/',timeout=30);r.raise_for_status();assert r.json()['photos']==4
report=dict(passed=True,actualNativeMetadata=True,actualBundledWorker=True,actualHttpRange=True,rangeStatus=clip.status_code,rangeBytes=len(clip.content),offset=meta['motion_photo_offset'],sourceSha256=original_sha,phonePhotoCount=4,personalWrites=False,nativeWindowIpc=False,physicalPhone=False)
(W/'native-copy-motion-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
p=W/'native-copy-report.json';old=json.loads(p.read_text());label='Actual native scanner/worker import preserves embedded Android Motion Photo bytes/offset; real authenticated phone detail and exact206video range remain byte-exact';assert label not in old['checks'];old['checks'].append(label);old['motionCopy']=report;p.write_text(json.dumps(old,indent=2),encoding='utf-8');print('PASS',label)

