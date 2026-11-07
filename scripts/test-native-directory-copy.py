"""Actual Rust scanner/pairer + bundled worker + real phone HTTP directory copy.

Generated fixtures only. The bounded test bridge invokes production preparation,
not Tauri window IPC; controlled process exits are not device/power-loss tests.
"""
from pathlib import Path
import hashlib,json,os,shutil,subprocess,sys,time,uuid
import requests
from PIL import Image
R=Path(__file__).resolve().parents[1];W=R/'work'/os.environ.get('FUSION_TEST_PHASE','integration-phase33')
read=lambda p:json.loads(Path(p).read_text(encoding='utf-8-sig'))
q=read(W/'qa-private.json');prior=read(W/'native-copy-report.json');assert q['work']==prior['work'];cfg=read(q['manifest'])
sys.path.insert(0,str(R/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_native import call
import fusion_folder_io as trees
def sha(p):
    with Path(p).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
assert sha(prior['nativeBinary'])==prior['nativeBinarySha256']
root=Path(cfg['libraries'][0]['uploadPath']);native=root.parents[1];assert native.resolve().is_relative_to((R/'work/integration-phase17').resolve())
run_id=uuid.uuid4().hex[:8]
cat=Catalog(cfg);source=root/('目录复制来源-'+run_id);source.mkdir();deep=source/'深层';deep.mkdir();(deep/'Empty').mkdir();(source/'.hidden').mkdir();(source/'.hidden'/'not-indexed.JPG').write_bytes(b'not media: preserved but unindexed')
(deep/'note.bin').write_bytes(b'unknown bytes');(source/'Empty').mkdir()
destination=root/('目录复制目标-'+run_id);destination.mkdir()
with cat.db('one',True) as c:
    album=c.execute('SELECT album_id FROM afolders WHERE path=?',(str(root),)).fetchone()[0]
    folder_ids={str(p):c.execute('INSERT INTO afolders(album_id,name,path) VALUES(?,?,?)',(album,p.name,str(p))).lastrowid for p in [source,deep,destination]}
python=R/'src-tauri/resources/mobile/python/python.exe';script=R/'src-tauri/resources/librephotos/fusion_local_files.py'
def worker(spec):
    deadline=time.monotonic()+90
    while True:
        result=subprocess.run([str(python),'-B',str(script)],input=json.dumps(dict(config=cfg,request=spec)).encode(),capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW)
        assert result.returncode==0,result.stderr[-2000:];reply=json.loads(result.stdout)
        if reply.get('ok'):return reply['value']
        # The real HTTP worker may already own recovery after a killed child.
        # Re-observe the SAME saved operation, never create another receipt.
        assert reply.get('code')=='native_file_pending' and time.monotonic()<deadline,reply;time.sleep(.2)
def import_photo(path,target):
    spec=call(cfg,'copy_prepare',dict(source=str(path),target=str(target),folder=folder_ids[str(target)],operation='import',policy='keep_both'));return worker(spec)
inputs=native/('directory-copy-input-'+run_id);inputs.mkdir();repro=read(R/'work/integration-phase17/upload-media-reproduction.json');retained=Path(repro['fixture'])/'upload';original_hashes={}
for name in ['Apple-Live.JPG','Apple-Live.MOV','Android-Motion.jpg']:
    original_hashes[name]=sha(retained/name);shutil.copy2(retained/name,inputs/name)
(inputs/'Apple-Live.AAE').write_bytes(b'generated Apple sidecar');(inputs/'Apple-Live.JPG.XMP').write_bytes(b'generated XMP')
live=import_photo(inputs/'Apple-Live.MOV',source);motion=import_photo(inputs/'Android-Motion.jpg',source)
chinese=inputs/'中文照片.JPG';Image.new('RGB',(392,281),(25,112,180)).save(chinese);os.utime(chinese,ns=(0,0));import_photo(chinese,deep)
if os.name=='nt':
    for p in [source,deep,source/'Apple-Live.JPG']:
        with open(str(p)+':中文备注','wb') as f:f.write(b'generated directory-copy ADS')
with cat.db('one',True) as c:c.execute('UPDATE afiles SET comments=?,is_favorite=1,embeds=? WHERE id=?',('keep source organization',b'preserve native vector bytes',live['file_id']))
original=trees.inventory(source);checks=[];crashes=[]
phone=requests.Session();phone.trust_env=False
reply=phone.post(q['url']+'/api/auth/token/obtain/',json=q['account'],timeout=30);reply.raise_for_status();phone.headers['Authorization']='Bearer '+reply.json()['access']
def passed(label):checks.append(label);print('PASS',label,flush=True)
def prepare(policy='keep_both',album_id=album,target=destination):
    return call(cfg,'folder_copy_prepare',dict(source=str(source),target=str(target),album=album_id,policy=policy))
def verify(value):
    copied=Path(value['path']);assert trees.matches(source,original) and trees.matches(copied,original,False)
    with cat.db('one') as c:
        folders={r['id']:r['path'] for r in c.execute('SELECT id,path FROM afolders WHERE album_id=?',(album,)) if Path(r['path']).is_relative_to(copied)}
        for folder_id,folder_path in folders.items():
            times=c.execute('SELECT created_at,modified_at FROM afolders WHERE id=?',(folder_id,)).fetchone();stat=Path(folder_path).stat()
            assert times['created_at']==int(getattr(stat,'st_birthtime',stat.st_ctime)) and abs(times['modified_at']-int(stat.st_mtime))<=1
        rows=[dict(r) for r in c.execute('SELECT * FROM afiles') if r['folder_id'] in folders]
        assert len(rows)==4 and len(folders)==4,(len(rows),len(folders))
        jpg=next(p for p in rows if p['name']=='Apple-Live.JPG');movie=next(p for p in rows if p['name']=='Apple-Live.MOV');android=next(p for p in rows if p['name']=='Android-Motion.jpg');cjk=next(p for p in rows if p['name']=='中文照片.JPG')
        assert jpg['id']!=live['file_id'] and jpg['live_photo_video_id']==movie['id'] and jpg['media_subtype']=='live_photo'
        assert android['motion_photo_offset']==repro['expectedAndroidVideoOffset'] and android['media_subtype']=='motion_photo'
        assert cjk['taken_date']==0 and cjk['width']==392 and cjk['height']==281
        assert cjk['name_pinyin']==call(cfg,'file_name_keys',dict(names=[cjk['name']]))['keys'][0]
        old=c.execute('SELECT * FROM afiles WHERE id=?',(live['file_id'],)).fetchone();assert old['comments']=='keep source organization' and old['is_favorite']==1 and old['embeds']==b'preserve native vector bytes'
    local=[p for p in cat.photos(library_id='one') if Path(p['path']).is_relative_to(copied)];assert len(local)==3
    response=phone.get(q['url']+'/api/sync/photos/',params=dict(page_size=1000),timeout=30);response.raise_for_status();remote={p['id'] for p in response.json()['items']};assert {p['uuid'] for p in local}<=remote
    for p in local:
        response=phone.get(q['url']+'/api/photos/'+p['uuid']+'/',timeout=30);response.raise_for_status();detail=response.json()
        if p['name'] in ('Apple-Live.JPG','Android-Motion.jpg'):
            assert len(detail['embedded_media'])==1
            clip=phone.get(q['url']+'/media/embedded_media/'+detail['embedded_media'][0]['id'],headers={'Range':'bytes=7-110'},timeout=30)
            expected=(copied/'Apple-Live.MOV').read_bytes()[7:111] if p['name']=='Apple-Live.JPG' else (copied/p['name']).read_bytes()[p['motion_photo_offset']+7:p['motion_photo_offset']+111]
            assert clip.status_code==206 and clip.content==expected
    return copied,rows
spec=prepare();value=worker(spec);copied,rows=verify(value);assert worker(spec)==value
passed('Actual native metadata/pairer, checked directory bytes/ADS/hidden/sidecars, new photo/folder IDs, epoch0 and pinyin; authenticated phone sync/Live/Motion exact206 ranges; one receipt')
second,second_rows=verify(worker(prepare()));assert second.name.endswith(' (1)') and copied.exists()
passed('Actual native folder keep-both creates one complete independent paired directory, visible immediately through the existing phone interface')
old_ids={p['id'] for p in rows};replacement,replaced_rows=verify(worker(prepare('replace')));assert replacement==copied and old_ids.isdisjoint({p['id'] for p in replaced_rows})
with cat.db('one') as c:assert not any(r[0] in old_ids for r in c.execute('SELECT id FROM afiles'))
passed('Actual native replacement uses complete tree publication and new native identities; old target IDs retire while source organization remains')
export=native/('directory-copy-export-'+run_id);export.mkdir();exported=worker(prepare(album_id=0,target=export));assert trees.matches(exported['path'],original,False) and exported['result']['photos']==0 and trees.matches(source,original)
passed('Actual native external folder export preserves the full original tree and adds no catalog rows')
bulk=root/('批量中文-'+run_id);bulk.mkdir()
with cat.db('one',True) as c:c.execute('INSERT INTO afolders(album_id,name,path) VALUES(?,?,?)',(album,bulk.name,str(bulk)))
for index in range(40):Image.new('RGB',(180,160),(index*5,80,120)).save(bulk/(f'中文照片{index:02d}.JPG'))
bulk_spec=call(cfg,'folder_copy_prepare',dict(source=str(bulk),target=str(destination),album=album,policy='keep_both'))
bulk_value=worker(bulk_spec)
with cat.db('one') as c:
    records=c.execute('SELECT a.id,a.name,a.name_pinyin,a.inode FROM afiles a JOIN afolders f ON f.id=a.folder_id WHERE f.path=?',(bulk_value['path'],)).fetchall();assert len(records)==40 and all(r['inode'] is not None for r in records)
for start in range(0,len(records),32):
    chunk=records[start:start+32];assert [r['name_pinyin'] for r in chunk]==call(cfg,'file_name_keys',dict(names=[r['name'] for r in chunk]))['keys']
assert all(sha(bulk/r['name'])==sha(Path(bulk_value['path'])/r['name']) for r in records)
passed('Forty actual Chinese filenames exceed the native32-name limit and copy successfully through bounded batches, with correct native pinyin, disk identities and exact bytes')
child_script=W/'directory-copy-child.py';child_script.write_text('''import importlib.abc,importlib.util,json,os,sys
from pathlib import Path
# Same plain-adapter-only boundary as the production one-shot 3.13 worker;
# never add the frozen service's 3.11 extension directory to sys.path.
class Adapters(importlib.abc.MetaPathFinder):
 def find_spec(self,fullname,path=None,target=None):
  if fullname.startswith('fusion_') and '.' not in fullname:
   source=Path(sys.argv[1])/(fullname+'.py')
   if source.is_file():return importlib.util.spec_from_file_location(fullname,source)
sys.meta_path.insert(0,Adapters())
from fusion_catalog import Catalog
from fusion_local_files import perform
data=json.loads(Path(sys.argv[2]).read_text(encoding='utf-8'))
perform(Catalog(data['config']),data['request'],lambda p:os._exit(77) if p==sys.argv[3] else None)
''',encoding='utf-8')
for point in ['directory_created:0','copy_created:0','published','committed']:
    spec=prepare();manifest=W/('directory-crash-'+point.replace(':','-')+'.private.json');manifest.write_text(json.dumps(dict(config=cfg,request=spec)),encoding='utf-8')
    child=subprocess.run([str(python),'-B',str(child_script.resolve()),str((R/'src-tauri/resources/librephotos').resolve()),str(manifest.resolve()),point],capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW)
    assert child.returncode==77,(point,child.stdout[-1000:],child.stderr[-2000:]);value=worker(spec);verify(value);crashes.append(point)
passed('Four actual bundled-worker process exits recover native-generated directory tasks to complete, immediately phone-visible paired copies')
request_id=str(uuid.uuid4());(W/'native-restart.request').write_text(json.dumps(dict(id=request_id)),encoding='utf-8');deadline=time.monotonic()+200
while not (W/'native-restart-result.json').exists() or read(W/'native-restart-result.json')['id']!=request_id:
    assert time.monotonic()<deadline,'Wait for existing QA native/HTTP restart acknowledgment';time.sleep(.5)
q=read(W/'qa-private.json');cfg=read(q['manifest']);cat=Catalog(cfg);verify(worker(spec))
assert all(sha(retained/name)==h for name,h in original_hashes.items())
passed('Actual native and frozen HTTP process restart retains the phone token, folder-copy receipt, every source byte and complete catalog pairs')
report=dict(passed=True,checks=checks,crashPoints=crashes,nativeBinary=prior['nativeBinary'],nativeBinarySha256=prior['nativeBinarySha256'],actualNativeMetadata=True,actualBundledPython=True,actualFrozenHttp=True,nativeWindowIpc=False,physicalPhone=False,personalWrites=False,scope=__doc__)
(W/'native-directory-copy-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
