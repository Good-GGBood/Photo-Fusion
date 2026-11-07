"""Real generated Windows descendants beyond MAX_PATH and journal recovery."""
from pathlib import Path
import importlib.util,json,os,sqlite3,subprocess,sys,uuid
ROOT=Path(__file__).resolve().parents[1];WORK=ROOT/'work/integration-phase24/long-folders';WORK.mkdir(parents=True,exist_ok=True)
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_local_files import perform,recover,ORIGIN
from fusion_file_plan import FileOperationError
from fusion_file_execution import marker_path
import fusion_folder_io as trees

if '--child' in sys.argv:
 data=json.loads(Path(sys.argv[2]).read_text(encoding='utf-8'))
 perform(Catalog(data['config']),data['request'],lambda s:os._exit(77) if s==sys.argv[3] else None);sys.exit(0)
assert os.name=='nt','This check exercises actual Windows path handling'
spec=importlib.util.spec_from_file_location('fixture',ROOT/'scripts/test-desktop-host.py');fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
checks=[];exits=[]
def setup(action='move'):
 home=WORK/uuid.uuid4().hex;home.mkdir();root=home/'Originals';root.mkdir();upload=home/'Uploads';upload.mkdir()
 db=home/'catalog.db';fixture.database(db,root,upload)
 source=root/'Trip';deep=source/('深层'*20)/('nested-'+'a'*80)/('more-'+'b'*80)
 trees._io_path(deep/'Empty').mkdir(parents=True)
 os.rename(trees._io_path(root/'fixture-0.jpg'),trees._io_path(deep/'fixture-0.jpg'))
 trees._io_path(deep/'notes.data').write_bytes(b'unknown file and named stream')
 with open(str(trees._io_path(deep/'notes.data'))+':checked-stream','wb') as f:f.write(b'preserved long-path ADS')
 target=Path('D:/PhotoFusion/work/long-folder-24')/home.name/'Target';target.mkdir(parents=True)
 assert target.resolve().is_relative_to(Path('D:/PhotoFusion/work').resolve())
 with sqlite3.connect(db) as c:
  c.execute("INSERT INTO afolders(id,album_id,name,path) VALUES(3,1,'Trip',?)",(str(source),))
  c.execute('INSERT INTO afolders(id,album_id,name,path) VALUES(4,1,?,?)',(deep.name,str(deep)))
  c.execute('UPDATE afiles SET folder_id=4,embeds=? WHERE id=1',(b'long-path-shared-vector',))
  c.execute("INSERT INTO albums(id,name,path,file_types,excluded_folders) VALUES(3,'Target',?,7,'[]')",(str(target),))
  c.execute("INSERT INTO afolders(id,album_id,name,path) VALUES(5,3,'Target',?)",(str(target),))
 cfg=dict(statePath=str(home/'host.db'),cachePath=str(home/'cache'),currentLibrary='one',enabled=False,libraries=[dict(id='one',database=str(db),uploadPath=str(upload))]);cat=Catalog(cfg)
 request=dict(origin=ORIGIN,scope='folder',library='one',folder_id=3,folder_path=str(source),action=action,operation_id=str(uuid.uuid4()))
 if action=='rename':request['name']='Trip Renamed';destination=source.with_name(request['name'])
 else:request.update(target_path=str(target),target_folder_id=5,target_album_id=3,policy='keep_both');destination=target/source.name
 original=trees.inventory(source);assert len(str(deep/'notes.data'))>300
 data=dict(config=cfg,request=request);manifest=home/'request.json';manifest.write_text(json.dumps(data),encoding='utf-8')
 return dict(home=home,source=source,destination=destination,original=original,cat=cat,request=request,manifest=manifest)
def verify(v):
 assert trees.matches(v['destination'],v['original'],v['request']['action']=='rename')
 assert not v['source'].exists() and not marker_path(v['cat'],'one').exists()
 with v['cat'].db('one') as c:
  assert c.execute('SELECT embeds FROM afiles WHERE id=1').fetchone()[0]==b'long-path-shared-vector'
  assert c.execute('SELECT COUNT(*) FROM afile_tags WHERE file_id=1').fetchone()[0]==1
  assert c.execute('SELECT phase FROM fusion_file_operations').fetchall()[0][0]=='done'
for action in ('rename','move'):
 v=setup(action);perform(v['cat'],v['request']);verify(v);checks.append(action)
v=setup()
def fail(stage):
 if stage=='copied:0':raise OSError('generated rollback boundary')
try:perform(v['cat'],v['request'],fail)
except FileOperationError:pass
else:raise AssertionError('expected fixture refusal')
assert trees.matches(v['source'],v['original']) and not v['destination'].exists() and not marker_path(v['cat'],'one').exists();checks.append('partial-copy rollback')
for stage in ('published','committed'):
 v=setup();child=subprocess.run([sys.executable,'-B',str(Path(__file__)),'--child',str(v['manifest']),stage],capture_output=True)
 assert child.returncode==77,(stage,child.returncode,child.stderr[-1000:])
 recover(v['cat']);verify(v);exits.append(stage)
report=dict(passed=True,checks=checks,actualProcessExits=exits,actualCAndDVolumes=True,descendantPathsOver300Characters=True,namedStreamsAndEmptyDirectoriesPreserved=True,generatedOnly=True,interpreter=sys.version)
(WORK.parent/'long-folder-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8');print('PASS long Windows descendant paths:',len(checks),'cases and',len(exits),'actual process exits')
