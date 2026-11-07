"""Real files/SQLite/process exits with synthetic scanner metadata.
Separate native codec/HTTP acceptance covers the production Rust preparation.
"""
from pathlib import Path
import hashlib,importlib.util,json,os,shutil,subprocess,sys,uuid
R=Path(__file__).resolve().parents[1];W=R/'work'/os.environ.get('FUSION_TEST_PHASE','integration-phase32')/'staged-state';W.mkdir(parents=True,exist_ok=True)
sys.path.insert(0,str(R/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_local_files import perform,recover,batch
from fusion_file_plan import FileOperationError
from fusion_copy_files import enqueue
if len(sys.argv)>1 and sys.argv[1]=='--child':
 data=json.loads(Path(sys.argv[2]).read_text(encoding='utf-8'));cat=Catalog(data['config'])
 def checkpoint(point):
  if point==sys.argv[3]:os._exit(77)
 if data.get('batch'):
  import fusion_local_files
  original=fusion_local_files.perform
  fusion_local_files.perform=lambda c,s:original(c,s,checkpoint)
  batch(cat,data['specs'])
 else:perform(cat,data['specs'][0],checkpoint)
 sys.exit(0)
loader=importlib.util.spec_from_file_location('fixture',R/'scripts/test-desktop-host.py');fixture=importlib.util.module_from_spec(loader);loader.loader.exec_module(fixture)
checks=[]
def passed(label):checks.append(label);print('PASS',label,flush=True)
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def setup(two=False):
 home=W/uuid.uuid4().hex;home.mkdir();source=home/'originals';upload=home/'upload';source.mkdir();upload.mkdir();db=home/'catalog.db';fixture.database(db,source,upload)
 cfg=dict(enabled=False,statePath=str(home/'host.db'),cachePath=str(home/'cache'),currentLibrary='one',libraries=[dict(id='one',database=str(db),uploadPath=str(upload))]);cat=Catalog(cfg)
 target=source/'Target';target.mkdir()
 with cat.db('one',True) as c:c.execute('INSERT INTO afolders(id,album_id,name,path) VALUES(3,1,?,?)',(target.name,str(target)))
 id=str(uuid.uuid4());stage=home/'cache/native-import-sources'/id;stage.mkdir(parents=True)
 context=dict(origin='photo-fusion-native-import-source-v1',id=id,library='one',folder=3,target=str(target),raw=False)
 (stage/'.photo-fusion-source.json').write_text(json.dumps(context),encoding='utf-8');(stage/'.source.lock').write_bytes(b'')
 specs=[];source_hashes={}
 for i in range(2 if two else 1):
  names=[f'Photo{i}.JPG',f'Photo{i}.MOV',f'Photo{i}.JPG.XMP'];resources=[]
  for n,name in enumerate(names):
   origin=source/name;origin.write_bytes((b'generated staged input '+bytes([i,n]))*30);source_hashes[str(origin)]=sha(origin);p=stage/name;shutil.copy2(origin,p)
   metadata=None if n==2 else dict(size=p.stat().st_size,file_type=n+1,width=320,height=240,taken_date=0,created_at=1,modified_at=int(p.stat().st_mtime),media_subtype='live_photo' if n==0 else None)
   resources.append(dict(source=str(p),suffix=['.JPG','.MOV','.JPG.XMP'][n],metadata=metadata,expected=dict(size=p.stat().st_size,mtime_ns=p.stat().st_mtime_ns,sha256=sha(p)),pair=1 if n==0 else None))
  specs.append(dict(scope='copy',origin='photo-fusion-desktop-file-v1',library='one',action='import',file_path=str(stage/names[0]),target_path=str(target),target_folder_id=3,policy='keep_both',operation_id=str(uuid.uuid4()),resources=resources,owned_staging=dict(directory=str(stage))))
 (stage/'.prepared.json').write_text(json.dumps(specs),encoding='utf-8')
 return home,cat,cfg,specs,target,stage,source_hashes
def originals_preserved(hashes):assert all(sha(Path(p))==h for p,h in hashes.items())

home,cat,cfg,specs,target,stage,hashes=setup();value=perform(cat,specs[0]);assert not stage.exists()
assert Path(value['path']).read_bytes()==Path(next(iter(hashes))).read_bytes();originals_preserved(hashes)
assert perform(cat,specs[0])['file_id']==value['file_id']
passed('Staged media/pairs/sidecars commit in the native catalog, consume only private inputs and replay one receipt after private directory cleanup')

home,cat,cfg,specs,target,stage,hashes=setup();specs[0]['owned_staging']['directory']=str(home/'originals')
try:perform(cat,specs[0])
except (FileOperationError,ValueError):pass
else:raise AssertionError('nonprivate source directory must not be consumed')
assert not list(target.iterdir());originals_preserved(hashes)
passed('A private-consume flag cannot select an original directory outside the bounded app staging root')

home,cat,cfg,specs,target,stage,hashes=setup();replacement=b'new cache content that must survive';source=Path(specs[0]['file_path'])
def changed(point):
 if point=='committed':source.write_bytes(replacement)
value=perform(cat,specs[0],changed);assert source.read_bytes()==replacement and value['result']['warnings'];originals_preserved(hashes)
assert Path(value['path']).read_bytes()!=replacement
passed('A new file appearing at a staged source after commit is retained; the copied photo keeps the originally verified bytes')

home,cat,cfg,specs,target,stage,hashes=setup()
with cat.db('one',True) as c:c.execute("CREATE TRIGGER fail_import BEFORE INSERT ON afiles WHEN NEW.folder_id=3 BEGIN SELECT RAISE(FAIL,'injected');END")
try:perform(cat,specs[0])
except FileOperationError:pass
else:raise AssertionError('injected SQL failure must fail')
assert not list(target.iterdir()) and all(Path(r['source']).exists() for r in specs[0]['resources']);originals_preserved(hashes)
passed('A real SQL insert failure rolls back published media and retains all staged inputs and original files')

home,cat,cfg,specs,target,stage,hashes=setup(two=True)
with cat.db('one') as c:assert c.execute('SELECT count(*) FROM fusion_file_operations').fetchone()[0]==0
queued=batch(cat,specs,True);assert [r['phase'] for r in queued]==['queued','queued']
assert all(Path(r['source']).exists() for s in specs for r in s['resources'])
recover(cat)
with cat.db('one') as c:assert c.execute('SELECT count(*) FROM afiles WHERE folder_id=3').fetchone()[0]==4;assert c.execute("SELECT count(*) FROM fusion_file_operations WHERE phase='done'").fetchone()[0]==2
assert not stage.exists();originals_preserved(hashes)
passed('All sealed batch families enqueue into the same journal before IO and recover with one row per photo/resource family')

home,cat,cfg,specs,target,stage,hashes=setup(two=True)
unneeded=Path(specs[1]['resources'][2]['source']);assert unneeded.resolve().is_relative_to(W.resolve());unneeded.unlink()
specs[1]['resources'][2]['source']=specs[0]['resources'][2]['source']
specs[1]['resources'][2]['expected']=dict(specs[0]['resources'][2]['expected'])
(stage/'.prepared.json').write_text(json.dumps(specs),encoding='utf-8')
batch(cat,specs,True);perform(cat,specs[0]);assert Path(specs[0]['resources'][2]['source']).exists()
perform(cat,specs[1]);assert not stage.exists();originals_preserved(hashes)
passed('An XMP used by two independent photo families remains until both journal commits, then only the owned shared input is consumed')

home,cat,cfg,specs,target,stage,hashes=setup(two=True)
context=json.loads((stage/'.photo-fusion-source.json').read_text(encoding='utf-8'));context['owned_sources']=False
(stage/'.photo-fusion-source.json').write_text(json.dumps(context),encoding='utf-8')
for spec in specs:
 spec.pop('owned_staging');spec['input_intent']=dict(directory=str(stage))
 for resource in spec['resources']:
  old=Path(resource['source']);assert old.resolve().is_relative_to(W.resolve());resource['source']=str(home/'originals'/old.name);old.unlink()
 spec['file_path']=spec['resources'][0]['source']
(stage/'.prepared.json').write_text(json.dumps(specs),encoding='utf-8')
batch(cat,[specs[0]]);assert (stage/'.prepared.json').exists();originals_preserved(hashes)
batch(cat,[specs[1]]);assert not stage.exists();originals_preserved(hashes)
passed('A backing-file intent survives separate worker chunks until all families commit; cleanup removes only its private records and no backing originals')

home,cat,cfg,specs,target,stage,hashes=setup();marker=stage/'.photo-fusion-source.json'
def changed_marker(point):
 if point=='committed':marker.write_bytes(marker.read_bytes()+b' ')
perform(cat,specs[0],changed_marker);assert marker.exists() and (stage/'.prepared.json').exists();originals_preserved(hashes)
passed('Private record cleanup preserves a changed marker instead of deleting it after media commit')

points=['prepared','marked','copy_created:0','copied:0','moving','moved:0','committed','cleaned:0','cleaned:1','cleaned:2','done_recorded']
for point in points:
 home,cat,cfg,specs,target,stage,hashes=setup();request=home/'request.json';request.write_text(json.dumps(dict(config=cfg,specs=specs)),encoding='utf-8')
 result=subprocess.run([sys.executable,str(Path(__file__)),'--child',str(request),point],capture_output=True);assert result.returncode==77,(point,result.stderr[-1300:])
 recover(cat);value=perform(cat,specs[0]);assert not stage.exists();originals_preserved(hashes)
 with cat.db('one') as c:assert c.execute('SELECT count(*) FROM afiles WHERE folder_id=3').fetchone()[0]==2
passed('Eleven actual child exits across copy/SQL/private-source cleanup recover one complete paired import without removing originals')

home,cat,cfg,specs,target,stage,hashes=setup(two=True);request=home/'request.json';request.write_text(json.dumps(dict(config=cfg,specs=specs,batch=True)),encoding='utf-8')
result=subprocess.run([sys.executable,str(Path(__file__)),'--child',str(request),'committed'],capture_output=True);assert result.returncode==77,result.stderr[-1000:]
with cat.db('one') as c:assert c.execute('SELECT count(*) FROM fusion_file_operations').fetchone()[0]==2
recover(cat);assert not stage.exists();originals_preserved(hashes)
with cat.db('one') as c:assert c.execute('SELECT count(*) FROM afiles WHERE folder_id=3').fetchone()[0]==4
passed('A killed first batch family leaves the second already queued; both finish through ordinary journal restart recovery')

(W.parent/'staged-state-report.json').write_text(json.dumps(dict(passed=True,checks=checks,actualChildExits=len(points)+1,syntheticMetadata=True,nativeCodecOrGui=False,personalWrites=False),indent=2),encoding='utf-8')
print('COMPLETE',len(checks),'staged input journal checks')
