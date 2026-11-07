"""Real native staging/codecs/reqwest, bundled worker and isolated HTTP.
Requires the explicitly held test-native-copy fixture, never a personal library.
Clipboard OS contents, Windows window IPC and physical phones are not exercised.
"""
from pathlib import Path
import hashlib,json,os,secrets,shutil,subprocess,sys,threading,time,uuid
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from PIL import Image
import requests
R=Path(__file__).resolve().parents[1];W=R/'work'/os.environ.get('FUSION_TEST_PHASE','integration-phase32')
sys.path.insert(0,str(R/'deployment/librephotos'))
from fusion_native import call,NativeUnavailable
from fusion_catalog import Catalog
def read(p):return json.loads(Path(p).read_text(encoding='utf-8-sig'))
def sha(p):
 with Path(p).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
q=read(W/'qa-private.json');assert q['work']==read(W/'native-copy-report.json')['work'],'Wait for the current held QA handshake';cfg=read(q['manifest']);native=Path(read(Path(q['work'])/'native-spec.json')['work'])
assert native.resolve().is_relative_to((R/'work/integration-phase17').resolve())
target=Path(cfg['libraries'][0]['uploadPath']);cat=Catalog(cfg)
with cat.db('one') as c:folder=c.execute('SELECT id FROM afolders WHERE path=?',(str(target),)).fetchone()[0]
source=native/('source-inputs-'+uuid.uuid4().hex[:8]);source.mkdir();checks=[]
def passed(label):checks.append(label);print('PASS',label,flush=True)
python=R/'src-tauri/resources/mobile/python/python.exe';script=R/'src-tauri/resources/librephotos/fusion_local_files.py'
def worker(data):
 process=subprocess.run([str(python),'-B',str(script)],input=json.dumps(dict(config=cfg,**data)).encode(),capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW)
 assert process.returncode==0,process.stderr[-1400:];value=json.loads(process.stdout);assert value['ok'],value;return value['value']
def begin():return call(cfg,'source_stage_begin',dict(folder=folder,target=str(target)))['id']
def put(id,name,path,modified_at=None):return call(cfg,'source_stage_put',dict(id=id,name=name,source=str(path),modifiedAt=modified_at))
def prepare(id):return call(cfg,'source_stage_prepare',dict(id=id))['requests']
phone=requests.Session();phone.trust_env=False
response=phone.post(q['url']+'/api/auth/token/obtain/',json=q['account'],timeout=30);response.raise_for_status();phone.headers['Authorization']='Bearer '+response.json()['access']
def api(path):
 r=phone.get(q['url']+'/api/'+path,timeout=30);r.raise_for_status();return r.json()
baseline=api('sync/counts/')['photos']
retained=Path(read(R/'work/integration-phase17/upload-media-reproduction.json')['fixture'])/'upload'
for old,new in [('Apple-Live.JPG','同批实况.JPG'),('Apple-Live.MOV','同批实况.MOV')]:shutil.copy2(retained/old,source/new)
(source/'同批实况.AAE').write_bytes(b'generated staged AAE');(source/'同批实况.JPG.XMP').write_bytes(b'generated staged XMP')
pixels=source/'剪贴板像素.png';Image.new('RGBA',(640,480),(90,170,220,255)).save(pixels)
hashes={str(p):sha(p) for p in source.iterdir()}
id=begin()
for p in source.iterdir():put(id,p.name,p,0 if p==pixels else None)
for name in ['../escape.JPG','.prepared.json','CON.jpg','同批实况.JPG']:
 try:put(id,name,pixels)
 except NativeUnavailable:pass
 else:raise AssertionError('invalid/duplicate staging input accepted: '+name)
specs=prepare(id);assert len(specs)==2
pixel_metadata=next(s['resources'][0]['metadata'] for s in specs if s['resources'][0]['source'].endswith('像素.png'))
assert pixel_metadata['taken_date']==0 and pixel_metadata['modified_at']==0
stage=Path(specs[0]['owned_staging']['directory']);assert stage.resolve().is_relative_to((native/'cache/native-import-sources').resolve())
assert call(cfg,'source_stage_pending',{})['batches']==[specs]
try:put(id,'迟到图片.png',pixels)
except NativeUnavailable:pass
else:raise AssertionError('sealed input batch changed')
values=worker(dict(batch_requests=specs));assert len(values)==2 and not stage.exists()
assert all(sha(Path(p))==h for p,h in hashes.items())
photos=cat.photos(library_id='one');new=[p for p in photos if p['id'] in {v['file_id'] for v in values}]
assert len(new)==2 and any(p['live_photo_video_id'] for p in new)
assert api('sync/counts/')['photos']==baseline+2
passed('Real native staging/decoding groups a Chinese Apple JPG+MOV/AAE/XMP and PNG pixels into two native photos; source files survive and only owned staging disappears')
assert worker(dict(batch_requests=specs))==values
passed('The same frozen batch replays exact native IDs and receipts after its staging directory was cleaned')

batch_id=str(uuid.uuid4());clip=call(cfg,'source_paths_prepare',dict(paths=[str(source/'同批实况.MOV'),str(source/'同批实况.JPG')],folder=folder,target=str(target),batch=batch_id))['requests']
assert len(clip)==1 and 'owned_staging' not in clip[0]
copied=worker(dict(batch_requests=clip));assert len(copied)==1 and all(sha(Path(p))==h for p,h in hashes.items())
assert not Path(clip[0]['input_intent']['directory']).exists()
assert api('sync/counts/')['photos']==baseline+3
passed('The production clipboard-file preparation deduplicates reversed MOV/JPG selection into one complete Live import and preserves every backing source; OS clipboard reading is separate')

hits=[];image_bytes=(source/'同批实况.JPG').read_bytes()
class Handler(BaseHTTPRequestHandler):
 def do_GET(self):
  hits.append(self.path);body=b'<html>not an image</html>' if self.path=='/invalid' else image_bytes
  self.send_response(200);self.send_header('Content-Type','image/jpeg');self.send_header('Content-Length',str(len(body)));self.send_header('Content-Disposition',"attachment; filename*=UTF-8''%E7%BD%91%E9%A1%B5%E5%AF%BC%E5%85%A5.JPG");self.end_headers();self.wfile.write(body)
 def log_message(self,*a):pass
server=ThreadingHTTPServer(('127.0.0.1',0),Handler);thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
try:
 url=f'http://127.0.0.1:{server.server_port}'
 downloaded=call(cfg,'source_url_prepare',dict(url=url+'/valid',folder=folder,target=str(target)))
 result=worker(dict(batch_requests=downloaded['requests']));assert len(result)==1 and Path(result[0]['path']).name=='网页导入.JPG';assert sha(Path(result[0]['path']))==hashes[str(source/'同批实况.JPG')]
 assert api('sync/counts/')['photos']==baseline+4
 passed('Actual reqwest HTTP download honors UTF-8 Content-Disposition, existing MIME/magic checks and native metadata before the same durable import/cleanup')
 before_files={p.name for p in target.iterdir()}
 try:call(cfg,'source_url_prepare',dict(url=url+'/invalid',folder=folder,target=str(target)))
 except NativeUnavailable:pass
 else:raise AssertionError('HTML mislabeled as JPEG must not import')
 assert {p.name for p in target.iterdir()}==before_files and api('sync/counts/')['photos']==baseline+4 and hits==['/valid','/invalid']
 passed('A real HTTP body mislabeled as JPEG cannot publish a file or native photo')
finally:server.shutdown();server.server_close();thread.join(timeout=5)

pending=begin();put(pending,'重启后导入.png',pixels);pending_specs=prepare(pending)
with cat.db('one') as c:assert c.execute('SELECT count(*) FROM fusion_file_operations WHERE operation_id=?',('desktop-file-'+pending_specs[0]['operation_id'],)).fetchone()[0]==0
identifier=str(uuid.uuid4());request=W/'native-restart.request';assert not request.exists();request.write_text(json.dumps(dict(id=identifier)),encoding='utf-8')
deadline=time.monotonic()+100
while True:
 result_file=W/'native-restart-result.json'
 if result_file.exists():
  restart=read(result_file)
  if restart['id']==identifier:break
 assert time.monotonic()<deadline,'specific native/HTTP restart handshake did not finish';time.sleep(.25)
assert restart['passed'] and restart['oldPid']!=restart['newPid'];q=read(W/'qa-private.json');cfg=read(q['manifest']);cat=Catalog(cfg)
assert pending_specs in call(cfg,'source_stage_pending',{})['batches']
queued=worker(dict(batch_requests=pending_specs,enqueue_only=True));assert [v['phase'] for v in queued]==['queued']
worker(dict(recover=True));assert api('sync/counts/')['photos']==baseline+5
assert not Path(pending_specs[0]['owned_staging']['directory']).exists()
with cat.db('one') as c:assert c.execute('SELECT phase FROM fusion_file_operations WHERE operation_id=?',('desktop-file-'+pending_specs[0]['operation_id'],)).fetchone()[0]=='done'
passed('An unqueued sealed input intent survives actual native+HTTP process restart, retains its stable request, enqueues into the existing journal and recovers one photo with phone login preserved')

for photo in cat.photos(library_id='one'):
 if photo['id'] not in {v['file_id'] for v in values+copied}:continue
 detail=api('photos/'+photo['uuid']+'/')
 if photo['live_photo_video_id']:
  embedded=detail['embedded_media'];assert len(embedded)==1
  r=phone.get(q['url']+'/media/embedded_media/'+embedded[0]['id'],headers={'Range':'bytes=5-108'},timeout=30);assert r.status_code==206 and r.content==(source/'同批实况.MOV').read_bytes()[5:109]
assert all(sha(Path(p))==h for p,h in hashes.items())
passed('Authenticated phone detail/sync and exact206 paired-video bytes agree with all newly imported native resources; no original input bytes changed')

binary=read(W/'native-copy-report.json');report=dict(passed=True,checks=checks,nativeBinary=binary['nativeBinary'],nativeBinarySha256=binary['nativeBinarySha256'],actualRustCodecsAndReqwest=True,actualBundledPython=True,actualFrozenHttp=True,actualNativeRestart=restart,phonePhotoDelta=5,sourceHashes=hashes,physicalPhone=False,osClipboardReading=False,nativeWindowIpc=False,nativePlayer=False,scope='Actual production staging/metadata/download helpers, real journal worker and HTTP, real fixture process restart. Startup intent reader/worker handoff exercised explicitly; no Tauri window, actual OS clipboard or full native GUI E2E claim.')
(W/'native-staged-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
print('COMPLETE',len(checks),'real staged native/HTTP checks')
