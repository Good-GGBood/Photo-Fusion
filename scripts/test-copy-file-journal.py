"""Generated-only copy/import IO/journal tests; metadata snapshots are synthetic.

These tests exercise the real native SQLite schema and copy/recovery executor,
not Rust codecs or GUI. Real native decoder/command acceptance is separate.
"""
from pathlib import Path
import argparse
from fusion_test_paths import distinct_volume_root
import hashlib,importlib.util,json,os,sqlite3,subprocess,sys,uuid
R=Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser()
parser.add_argument('--cross-volume-work',type=Path,help='Explicit external test root for a real second-volume check; omitted in isolated runs')
args,_unknown=parser.parse_known_args()
W=R/'work'/os.environ.get('FUSION_TEST_PHASE','integration-phase31')/'copy-state';W.mkdir(parents=True,exist_ok=True)
sys.path.insert(0,str(R/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_local_files import perform,recover
from fusion_file_execution import marker_path
from fusion_file_plan import FileOperationError
from fusion_copy_files import enqueue
if len(sys.argv)>1 and sys.argv[1]=='--child':
 data=json.loads(Path(sys.argv[2]).read_text())
 def checkpoint(name):
  if name==sys.argv[3]:os._exit(77)
 perform(Catalog(data['config']),data['spec'],checkpoint);sys.exit(0)
loader=importlib.util.spec_from_file_location('fixture',R/'scripts/test-desktop-host.py');fixture=importlib.util.module_from_spec(loader);loader.loader.exec_module(fixture)
checks=[]
def passed(label):checks.append(label);print('PASS',label,flush=True)
def sha(p):
 with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def setup(action='copy',cross=False):
 home=W/uuid.uuid4().hex;home.mkdir();source=home/'source';upload=home/'upload';source.mkdir();upload.mkdir();db=home/'catalog.db';fixture.database(db,source,upload)
 if os.environ.get('FUSION_TEST_MOTION_FIELDS')=='1':
  with sqlite3.connect(db) as c:
   c.execute('ALTER TABLE afiles ADD COLUMN motion_photo_length INTEGER')
   c.execute('ALTER TABLE afiles ADD COLUMN motion_photo_detector_version INTEGER')
   c.execute('ALTER TABLE afiles ADD COLUMN motion_photo_source_sha256 TEXT')
 cfg=dict(enabled=False,statePath=str(home/'host.db'),cachePath=str(home/'cache'),currentLibrary='one',libraries=[dict(id='one',database=str(db),uploadPath=str(upload))]);cat=Catalog(cfg)
 target=source/'Target'
 if cross:
  if args.cross_volume_work is None:raise AssertionError('cross-volume fixture requires --cross-volume-work; isolated runs skip it')
  target=distinct_volume_root(args.cross_volume_work,source)/home.name
 target.mkdir(parents=True)
 with cat.db('one',True) as c:
  if cross:c.execute("INSERT INTO albums(id,name,path,file_types,small_image_filter,excluded_folders) VALUES(3,'cross',?,7,0,'[]')",(str(target),))
  c.execute('INSERT INTO afolders(id,album_id,name,path) VALUES(3,?,?,?)',(3 if cross else 1,target.name,str(target)))
 photo=source/'fixture-0.jpg';movie=source/'fixture-0.MOV';movie.write_bytes(b'generated grouping bytes, not decoded video');sidecar=source/'fixture-0.JPG.XMP';sidecar.write_bytes(b'generated sidecar metadata')
 rows=[]
 for index,path in enumerate([photo,movie,sidecar]):
  metadata=None if index==2 else dict(size=path.stat().st_size,file_type=index+1,width=320,height=240,format_label='JPG' if index==0 else 'MOV',created_at=1,modified_at=int(path.stat().st_mtime),taken_date=0,media_subtype='live_photo' if index==0 else None)
  rows.append(dict(source=str(path),suffix=['.jpg','.MOV','.JPG.XMP'][index],metadata=metadata,expected=dict(size=path.stat().st_size,mtime_ns=path.stat().st_mtime_ns,sha256=sha(path)),pair=1 if index==0 else None))
 if os.environ.get('FUSION_TEST_MOTION_FIELDS')=='1':
  rows[0]['metadata'].update(motion_photo_offset=1,motion_photo_length=min(10,rows[0]['expected']['size']-1),motion_photo_detector_version=2,motion_photo_source_sha256=rows[0]['expected']['sha256'])
 spec=dict(scope='copy',origin='photo-fusion-desktop-file-v1',library='one',action=action,file_path=str(photo),target_path=str(target),target_folder_id=3,policy='keep_both',operation_id=str(uuid.uuid4()),resources=rows)
 return home,cat,cfg,spec,target,photo

home,cat,cfg,spec,target,source=setup();before=source.read_bytes();old=cat.photos(None,True)
value=perform(cat,spec);assert source.read_bytes()==before and Path(value['path']).read_bytes()==before
if os.environ.get('FUSION_TEST_MOTION_FIELDS')=='1':
 with cat.db('one') as c:
  result=c.execute('SELECT motion_photo_offset,motion_photo_length,motion_photo_detector_version,motion_photo_source_sha256 FROM afiles WHERE id=?',(value['file_id'],)).fetchone()
 assert tuple(result)==(1,spec['resources'][0]['metadata']['motion_photo_length'],2,sha(source))
 passed('Copy retains validated embedded-video bounds and source digest on a migrated catalog')
with cat.db('one') as c:
 row=c.execute('SELECT * FROM afiles WHERE id=?',(value['file_id'],)).fetchone();assert row['taken_date']==0 and row['media_subtype']=='live_photo' and row['live_photo_video_id']!=value['file_id'];assert c.execute('SELECT name FROM afiles WHERE id=?',(row['live_photo_video_id'],)).fetchone()[0]=='fixture-0.MOV'
 assert c.execute('SELECT count(*) FROM afile_tags WHERE file_id=1').fetchone()[0]==1
assert all(Path(r['source']).exists() for r in spec['resources']) and not marker_path(cat,'one').exists()
assert perform(cat,spec)['file_id']==value['file_id']
passed('New native identities and paired rows commit together; source bytes/tags remain, epoch0 retained, same receipt replays once')

if os.environ.get('FUSION_TEST_MOTION_FIELDS')=='1':
 home,cat,cfg,spec,target,source=setup();spec['resources'][0]['metadata']['motion_photo_source_sha256']='0'*64
 try:perform(cat,spec)
 except FileOperationError:pass
 else:raise AssertionError('motion metadata bound to different bytes must be rejected')
 assert not list(target.iterdir()) and source.exists();passed('Mismatched embedded-video source digest is rejected without publishing or deleting originals')

home,cat,cfg,spec,target,source=setup('import');source.write_bytes(source.read_bytes()+b'changed')
try:perform(cat,spec)
except FileOperationError:pass
else:raise AssertionError('stale metadata must be rejected')
assert not list(target.iterdir());passed('Changed source after native metadata snapshot is rejected before publishing')

home,cat,cfg,spec,target,source=setup();(target/source.name).write_bytes(b'existing primary');(target/'fixture-0(1).MOV').write_bytes(b'existing companion')
value=perform(cat,spec);assert Path(value['path']).name=='fixture-0(2).jpg' and (target/'fixture-0(2).MOV').is_file() and (target/'fixture-0(2).JPG.XMP').is_file();assert (target/source.name).read_bytes()==b'existing primary'
passed('Keep-both chooses one free suffix for all components and retains every competing file')

home,cat,cfg,spec,target,source=setup()
def late(name):
 if name=='copied:0':(target/source.name).write_bytes(b'late competing destination')
try:perform(cat,spec,late)
except FileOperationError:pass
else:raise AssertionError('late collision must fail')
assert (target/source.name).read_bytes()==b'late competing destination' and source.exists() and not marker_path(cat,'one').exists()
passed('A real late destination collision survives; owned copies roll back and source remains')

home,cat,cfg,spec,target,source=setup()
with cat.db('one',True) as c:c.execute("CREATE TRIGGER copy_test_fail BEFORE INSERT ON afiles WHEN NEW.folder_id=3 BEGIN SELECT RAISE(FAIL,'injected SQL failure');END")
try:perform(cat,spec)
except FileOperationError:pass
else:raise AssertionError('injected SQL failure must fail')
assert not list(target.iterdir()) and all(Path(r['source']).exists() for r in spec['resources']) and not marker_path(cat,'one').exists()
passed('Injected native SQL insert failure rolls back every published copy and clears only its journal barrier')

home,cat,cfg,spec,target,source=setup();old=perform(cat,spec);old_id=old['file_id'];source.write_bytes(source.read_bytes()+b'new version')
spec['operation_id']=str(uuid.uuid4());spec['policy']='replace';spec['resources'][0]['metadata'].update(size=source.stat().st_size,modified_at=int(source.stat().st_mtime));spec['resources'][0]['expected'].update(size=source.stat().st_size,mtime_ns=source.stat().st_mtime_ns,sha256=sha(source))
if os.environ.get('FUSION_TEST_MOTION_FIELDS')=='1':spec['resources'][0]['metadata']['motion_photo_source_sha256']=sha(source)
new=perform(cat,spec);assert new['file_id']!=old_id and Path(new['path']).read_bytes()==source.read_bytes()
with cat.db('one') as c:assert not c.execute('SELECT 1 FROM afiles WHERE id=?',(old_id,)).fetchone();assert c.execute('SELECT count(*) FROM afiles WHERE folder_id=3').fetchone()[0]==2
assert not marker_path(cat,'one').exists() and all(Path(r['source']).exists() for r in spec['resources'])
passed('Replace parks and replaces the complete existing family and native IDs, without treating its own MOV as a conflicting shared resource')

home,cat,cfg,spec,target,source=setup();old=perform(cat,spec);old_bytes=Path(old['path']).read_bytes();spec['operation_id']=str(uuid.uuid4());spec['policy']='replace'
def competing_edit(name):
 if name=='moved:0':
  with cat.db('one',True) as c:c.execute('UPDATE afiles SET comments=? WHERE id=?',('concurrent metadata edit',old['file_id']))
try:perform(cat,spec,competing_edit)
except FileOperationError:pass
else:raise AssertionError('changed target metadata must be preserved')
with cat.db('one') as c:assert c.execute('SELECT comments FROM afiles WHERE id=?',(old['file_id'],)).fetchone()[0]=='concurrent metadata edit'
assert Path(old['path']).read_bytes()==old_bytes and not marker_path(cat,'one').exists()
passed('A concurrent target metadata edit invalidates replacement and restores old files without losing the newer comment')

home,cat,cfg,spec,target,source=setup()
def cancel(name):
 if name=='copied:0':
  with cat.db('one',True) as c:c.execute('UPDATE fusion_file_operations SET cancel_requested=1')
try:perform(cat,spec,cancel)
except FileOperationError:pass
else:raise AssertionError('cancel must stop publication')
assert not list(target.iterdir()) and source.exists() and not marker_path(cat,'one').exists()
with cat.db('one') as c:assert c.execute('SELECT phase FROM fusion_file_operations').fetchone()[0]=='cancelled'
passed('Cancellation after a real staged copy removes only owned temporaries and retains every source')

home,cat,cfg,spec,target,source=setup();outside=home/'export';outside.mkdir();spec.pop('target_folder_id');spec['target_path']=str(outside)
with cat.db('one') as c:before=c.execute('SELECT count(*) FROM afiles').fetchone()[0]
value=perform(cat,spec);assert value['file_id'] is None and Path(value['path']).read_bytes()==source.read_bytes()
with cat.db('one') as c:assert c.execute('SELECT count(*) FROM afiles').fetchone()[0]==before
passed('Export outside all managed roots keeps complete files and source data without creating an unrelated catalog row')

home,cat,cfg,spec,target,source=setup();enqueue(cat,spec)
other=home/'other';other_upload=home/'other-upload';other.mkdir();other_upload.mkdir();other_db=home/'other.db';fixture.database(other_db,other,other_upload)
cfg['libraries'].append(dict(id='two',database=str(other_db),uploadPath=str(other_upload)));cfg['currentLibrary']='two'
cat=Catalog(cfg)
recover(cat)
with cat.db('one') as c:assert c.execute('SELECT phase FROM fusion_file_operations').fetchone()[0]=='done';assert c.execute('SELECT count(*) FROM afiles WHERE folder_id=3').fetchone()[0]==2
with cat.db('two') as c:assert c.execute('SELECT count(*) FROM afiles').fetchone()[0]==3
assert (target/source.name).read_bytes()==source.read_bytes()
passed('An already accepted job recovers into its pinned library after the active library changes; the other native catalog stays unchanged')

crashes=[]
for point in ['prepared','marked','copy_created:0','copied:0','moving','moved:2','moved:0','committed','done_recorded']:
 home,cat,cfg,spec,target,source=setup('import');request=home/'request.json';request.write_text(json.dumps(dict(config=cfg,spec=spec)),encoding='utf-8')
 result=subprocess.run([sys.executable,str(Path(__file__)), '--child',str(request),point],capture_output=True);assert result.returncode==77,(point,result.stderr[-1000:])
 recover(cat);value=perform(cat,spec);assert Path(value['path']).read_bytes()==source.read_bytes() and not marker_path(cat,'one').exists()
 with cat.db('one') as c:assert c.execute('SELECT count(*) FROM afiles WHERE folder_id=3').fetchone()[0]==2
 crashes.append(point)
passed('Nine actual child-process exits recover pre/post commit into one complete paired import without deleting its sources')

if os.name=='nt' and args.cross_volume_work:
 home,cat,cfg,spec,target,source=setup(cross=True);assert source.stat().st_dev!=target.stat().st_dev
 stream=Path(str(source)+':copy31');stream.write_bytes(b'generated alternate stream')
 spec['resources'][0]['expected'].update(mtime_ns=source.stat().st_mtime_ns)
 spec['resources'][0]['metadata']['modified_at']=int(source.stat().st_mtime)
 value=perform(cat,spec);assert Path(str(value['path'])+':copy31').read_bytes()==stream.read_bytes() and source.exists()
 passed('Actual distinct-volume copy retains the source and Windows alternate stream')
else:
 print('SKIP distinct-volume copy/ADS: no --cross-volume-work supplied; no external volume was accessed',flush=True)

(W.parent/'copy-state-report.json').write_text(json.dumps(dict(passed=True,checks=checks,actualProcessExitPoints=crashes,syntheticMetadataSnapshots=True,nativeCodecTest=False,nativeGuiE2E=False,personalWrites=False,skipped=['distinct-volume copy/ADS'] if args.cross_volume_work is None else []),indent=2),encoding='utf-8')
print('COMPLETE',len(checks),'copy/import journal checks')
