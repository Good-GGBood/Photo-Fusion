"""Production Rust date/group preparation, bundled journal and actual phone HTTP.

Generated/retained QA inputs only. Startup reader/handoff is exercised explicitly;
no Tauri window IPC, physical background or power-loss acceptance claim.
"""
from pathlib import Path
import datetime as dt,hashlib,io,json,os,shutil,subprocess,sys,time,uuid
import requests
from PIL import Image
R=Path(__file__).resolve().parents[1];W=R/'work'/os.environ.get('FUSION_TEST_PHASE','integration-phase34');read=lambda p:json.loads(Path(p).read_text(encoding='utf-8-sig'))
q=read(W/'qa-private.json');prior=read(W/'native-copy-report.json');assert q['work']==prior['work'];cfg=read(q['manifest'])
sys.path.insert(0,str(R/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_native import call
from fusion_capture_time import local_time
from fusion_file_plan import FileOperationError
def sha(p):
    with Path(p).open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()
assert sha(prior['nativeBinary'])==prior['nativeBinarySha256']
upload=Path(cfg['libraries'][0]['uploadPath']);native=upload.parents[1];assert native.resolve().is_relative_to((R/'work/integration-phase17').resolve())
cat=Catalog(cfg);identifier=uuid.uuid4().hex[:8];source=native/('date-input-'+identifier);source.mkdir();inputs=source/'深层';inputs.mkdir();target=upload/('日期整理-'+identifier);target.mkdir()
with cat.db('one',True) as c:
    album=c.execute('SELECT album_id FROM afolders WHERE path=?',(str(upload),)).fetchone()[0]
    c.execute('INSERT INTO afolders(album_id,name,path) VALUES(?,?,?)',(album,target.name,str(target)))
python=R/'src-tauri/resources/mobile/python/python.exe';script=R/'src-tauri/resources/librephotos/fusion_local_files.py'
def worker(data):
    deadline=time.monotonic()+90
    while True:
        p=subprocess.run([str(python),'-B',str(script)],input=json.dumps(dict(config=cfg,**data)).encode(),capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW)
        assert p.returncode==0,p.stderr[-2000:];reply=json.loads(p.stdout)
        if reply.get('ok'):return reply['value']
        assert reply.get('code')=='native_file_pending' and time.monotonic()<deadline,reply;time.sleep(.2)
def prepare(base,layout='day',source_path=source,raw=False,batch_id=None,completed=None):
    return call(cfg,'organize_prepare',dict(source=str(source_path),target=str(base),album=album,layout=layout,raw=raw,batch=batch_id or str(uuid.uuid4()),completed=completed or []))
def base(name):
    p=target/name;p.mkdir()
    with cat.db('one',True) as c:c.execute('INSERT INTO afolders(album_id,name,path) VALUES(?,?,?)',(album,p.name,str(p)))
    return p
def run(data):
    requests=data['requests'];worker(dict(batch_requests=requests,enqueue_only=True));deadline=time.monotonic()+100
    while True:
        worker(dict(recover=True))
        with cat.db('one') as c:
            rows=[dict(r) for r in c.execute("SELECT phase,error FROM fusion_file_operations WHERE user_id=0 AND json_valid(request) AND json_extract(request,'$.native.organize.batch')=?",(data['batch'],))]
        assert not any(r['phase'] in ('failed','cancelled','needs_attention') for r in rows),rows
        if len(rows)==len(requests) and all(r['phase']=='done' for r in rows):break
        assert time.monotonic()<deadline,'Actual date journal completion deadline';time.sleep(.3)
    return [worker(dict(request=request)) for request in requests]
phone=requests.Session();phone.trust_env=False
r=phone.post(q['url']+'/api/auth/token/obtain/',json=q['account'],timeout=30);r.raise_for_status();phone.headers['Authorization']='Bearer '+r.json()['access']
def api(path,method='GET',**kwargs):
    r=phone.request(method,q['url']+'/api/'+path,timeout=40,**kwargs);r.raise_for_status();return r.json()
checks=[];crashes=[]
def passed(label):checks.append(label);print('PASS',label,flush=True)
repro=read(R/'work/integration-phase17/upload-media-reproduction.json');retained=Path(repro['fixture'])/'upload';retained_hashes={n:sha(retained/n) for n in ['Apple-Live.JPG','Apple-Live.MOV']}
# A generated extra EXIF APP1 fixes the photo's date while retaining the original
# generated Apple identifier. The paired MOV deliberately retains another date.
payload=(retained/'Apple-Live.JPG').read_bytes();exif=Image.Exif();exif[36867]='1999:12:31 23:30:00';encoded=exif.tobytes();(inputs/'成组实况.JPG').write_bytes(payload[:2]+b'\xff\xe1'+(len(encoded)+2).to_bytes(2,'big')+encoded+payload[2:]);shutil.copy2(retained/'Apple-Live.MOV',inputs/'成组实况.MOV')
(inputs/'成组实况.AAE').write_bytes(b'generated Apple edit sidecar');(inputs/'成组实况.JPG.XMP').write_bytes(b'generated XMP sidecar')
exif=Image.Exif();exif[36867]='2024:02:29 18:12:00';Image.new('RGB',(392,281),(90,160,30)).save(inputs/'闰日照片.JPG',exif=exif)
Image.new('RGB',(320,240),(12,40,180)).save(inputs/'epoch.JPG');os.utime(inputs/'epoch.JPG',ns=(0,0))
source_hashes={str(p):sha(p) for p in inputs.iterdir() if p.is_file()};layouts={}
for layout in ['day','month','year','none']:
    destination=base(layout);prepared=prepare(destination,layout);assert not prepared['failedPaths'] and len(prepared['requests'])==3
    live=next(r for r in prepared['requests'] if any(v['metadata'] and v['metadata']['media_subtype']=='live_photo' for v in r['resources']));assert len([r for r in live['resources'] if r['metadata']])==2
    assert live['resources'][0]['metadata']['taken_date']!=live['resources'][1]['metadata']['taken_date'],'fixture must really have different photo/movie dates'
    for request in prepared['requests']:
        timestamp=request['resources'][0]['metadata']['taken_date'];date=local_time(timestamp,cat.capture_zone)
        relative={'day':date.strftime('%Y/%Y-%m-%d'),'month':date.strftime('%Y/%Y-%m'),'year':date.strftime('%Y'),'none':''}[layout]
        assert request['organize']['relative']==relative and Path(request['target_path'])==destination.joinpath(*relative.split('/'))
    values=run(prepared);layouts[layout]=[dict(path=v['path'],file_id=v['file_id']) for v in values]
    for request,value in zip(prepared['requests'],values,strict=True):
        p=cat.photos(only_id=value['file_id'],library_id='one')[0];assert p['taken_date']==request['resources'][0]['metadata']['taken_date']
        assert sha(value['path'])==sha(request['resources'][0]['source'])
        physical=Path(value['path']).stat()
        assert p['modified_at']==int(physical.st_mtime) and p['created_at']==int(getattr(physical,'st_birthtime',physical.st_ctime))
        with cat.db('one') as c:
            folder=c.execute('SELECT created_at,modified_at,path FROM afolders WHERE id=?',(p['folder_id'],)).fetchone();stat=Path(folder['path']).stat()
            if request['organize']['relative']:
                assert folder['created_at']==int(getattr(stat,'st_birthtime',stat.st_ctime)) and abs(folder['modified_at']-int(stat.st_mtime))<=1
            else:
                assert folder['created_at'] is None and folder['modified_at'] is None,'Existing selected base metadata must remain unchanged'
        if p['live_photo_video_id']:
            detail=api('photos/'+p['uuid']+'/');assert len(detail['embedded_media'])==1
            clip=phone.get(q['url']+'/media/embedded_media/'+detail['embedded_media'][0]['id'],headers={'Range':'bytes=7-110'},timeout=30);assert clip.status_code==206 and clip.content==(inputs/'成组实况.MOV').read_bytes()[7:111]
    visible={p['id'] for p in api('sync/photos/',params=dict(page_size=1000))['items']};assert {cat.photos(only_id=v['file_id'],library_id='one')[0]['uuid'] for v in values}<=visible
passed('Actual native EXIF/epoch0 and unequal-date Apple JPG/MOV group together before all four layouts; sidecars/new IDs, phone sync/detail and exact206 companion bytes agree')
again=run(prepare(target/'day'));assert {v['file_id'] for v in again}=={v['file_id'] for v in layouts['day']} and all(v['result']['skipped'] for v in again)
passed('A fresh native batch deduplicates complete already indexed resource groups without duplicating photos')

# Old copied rows used NULL inode; exercise that compatibility explicitly on
# generated data while applying a real authenticated manual-time edit.
manual_source=base('manual-source');manual_target=base('manual-target')
with cat.db('one') as c:manual_folder=c.execute('SELECT id FROM afolders WHERE path=?',(str(manual_source),)).fetchone()[0]
imported=worker(dict(request=call(cfg,'copy_prepare',dict(source=str(inputs/'epoch.JPG'),target=str(manual_source),folder=manual_folder,operation='import',policy='keep_both'))))
p=cat.photos(only_id=imported['file_id'],library_id='one')[0];clock=api('photos/'+p['uuid']+'/capture-time/');change=api('photos/'+p['uuid']+'/capture-time/','PATCH',json=dict(operation_id='organize-clock-'+uuid.uuid4().hex,base_revision=clock['revision'],action='set',wall_clock='2010-01-02T01:00:00',utc_offset='+00:00'));manual_seconds=change['capture_time']['epoch_ms']//1000
with cat.db('one',True) as c:c.execute('UPDATE afiles SET inode=NULL WHERE id=?',(p['id'],))
prepared=prepare(manual_target,source_path=manual_source);assert prepared['requests'][0]['organize']['capture_overrides']==[dict(resource=0,seconds=manual_seconds)]
value=run(prepared)[0];copied=cat.photos(only_id=value['file_id'],library_id='one')[0];clock=api('photos/'+copied['uuid']+'/capture-time/');assert clock['manual'] and clock['epoch_ms']==manual_seconds*1000 and clock['source_epoch_ms']==0
with cat.db('one') as c:assert c.execute('SELECT inode FROM afiles WHERE id=?',(value['file_id'],)).fetchone()[0] is not None
passed('Real HTTP manual time on an old NULL-inode source controls the native date path and survives copied native metadata as a resettable override; new rows record actual disk identity')

raw_sample=next(v for v in read(R/'work/integration-phase17/public-samples-report.json') if Path(v['local']).suffix.lower()=='.cr2');assert sha(raw_sample['local'])==raw_sample['sha256']
raw_source=native/('date-raw-'+identifier);raw_source.mkdir();shutil.copy2(raw_sample['local'],raw_source/'Camera.CR2');Image.new('RGB',(392,281),(90,160,30)).save(raw_source/'Camera.JPG')
unpaired=prepare(base('raw-off'),source_path=raw_source,raw=False);paired=prepare(base('raw-on'),source_path=raw_source,raw=True)
assert len(unpaired['requests'])==2 and len(paired['requests'])==1 and paired['requests'][0]['resources'][0]['metadata']['file_type']==3
values=run(paired);p=cat.photos(only_id=values[0]['file_id'],library_id='one')[0];assert p['media_subtype']=='raw_jpeg_pair' and p['live_photo_video_id']
detail=api('photos/'+p['uuid']+'/');preview=phone.get(q['url']+detail['big_thumbnail_url'],timeout=60);preview.raise_for_status()
with Image.open(io.BytesIO(preview.content)) as image:image.load();assert image.width>0 and image.height>0
assert sha(raw_sample['local'])==raw_sample['sha256'] and sha(Path(values[0]['path']))==raw_sample['sha256']
passed('Actual retained Canon CR2 native parsing, current RAW/JPEG policy and a genuine HTTP decoded preview work through the same date journal, with sample bytes retained')

pending=prepare(base('restart'));assert pending['requests'] in call(cfg,'organize_pending',{})['batches']
request_id=str(uuid.uuid4());(W/'native-restart.request').write_text(json.dumps(dict(id=request_id)),encoding='utf-8');deadline=time.monotonic()+200
while not (W/'native-restart-result.json').exists() or read(W/'native-restart-result.json')['id']!=request_id:
    assert time.monotonic()<deadline,'Specific native/HTTP restart acknowledgment';time.sleep(.4)
q=read(W/'qa-private.json');cfg=read(q['manifest']);cat=Catalog(cfg);assert pending['requests'] in call(cfg,'organize_pending',{})['batches'];run(pending)
assert api('sync/counts/')['photos']>0
passed('A sealed but unqueued date intent survives real native/HTTP restart; the production pending reader explicitly hands the same IDs to existing journal recovery, preserving phone login')
cancelled=prepare(base('cancelled'));worker(dict(batch_requests=cancelled['requests'],enqueue_only=True));worker(dict(organize_cancel=cancelled['batch'],library='one'));assert cancelled['requests'] not in call(cfg,'organize_pending',{})['batches']
deadline=time.monotonic()+80
while True:
    worker(dict(recover=True))
    with cat.db('one') as c:rows=[dict(r) for r in c.execute("SELECT phase,error FROM fusion_file_operations WHERE json_valid(request) AND json_extract(request,'$.native.organize.batch')=?",(cancelled['batch'],))]
    assert not any(r['phase'] in ('failed','needs_attention') for r in rows),rows
    if all(r['phase'] in ('done','cancelled') for r in rows):break
    assert time.monotonic()<deadline,rows;time.sleep(.3)
assert all(sha(p)==h for p,h in source_hashes.items()) and all(sha(retained/n)==h for n,h in retained_hashes.items())
passed('Persistent cancel excludes its sealed date intent from restart handoff, leaves only finished/cancelled accepted receipts, and preserves every original input byte')
report=dict(passed=True,checks=checks,nativeBinary=prior['nativeBinary'],nativeBinarySha256=prior['nativeBinarySha256'],actualNativePreparation=True,actualBundledPython=True,actualFrozenHttp=True,actualNativeAndHttpRestart=True,layouts=layouts,rawSampleSha256=raw_sample['sha256'],nativeWindowIpc=False,physicalPhone=False,personalWrites=False,scope=__doc__)
(W/'native-organize-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
