"""Real generated directory journal/SQL, concurrency and actual43 recovery.

Scanner metadata is synthetic in these state tests; no GUI/phone/power-loss
claim. No original directory is selected, and no recursive deletion is used.
"""
from pathlib import Path
import argparse,ast,importlib.util,json,os,sqlite3,subprocess,sys,uuid
from fusion_test_paths import legacy_runtime_root
R=Path(__file__).resolve().parents[1];W=R/'work/integration-phase36';W.mkdir(parents=True,exist_ok=True)
parser=argparse.ArgumentParser()
parser.add_argument('--legacy-runtime-work',type=Path)
args,_unknown=parser.parse_known_args()
try:LEGACY=legacy_runtime_root(R,args.legacy_runtime_work) if args.legacy_runtime_work else None
except (ValueError,OSError) as error:parser.error(str(error))
RUN_LEGACY=LEGACY is not None
if '--old-child' in sys.argv:
    if LEGACY is None:parser.error('--old-child requires --legacy-runtime-work')
    # Read exact shipped43 plain adapters with this Python runtime; never put
    # the other runtime's frozen extension directory on sys.path.
    import importlib.abc
    old=LEGACY
    class Finder(importlib.abc.MetaPathFinder):
        def find_spec(self,name,path=None,target=None):
            p=old/(name+'.py')
            if name.startswith('fusion_') and '.' not in name and p.is_file():return importlib.util.spec_from_file_location(name,p)
    sys.meta_path.insert(0,Finder())
else:sys.path.insert(0,str(R/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_local_files import perform,recover,enqueue,ORIGIN
from fusion_file_plan import FileOperationError
import fusion_folder_io as trees
from fusion_file_execution import marker_path
from PIL import Image

def read(p):return json.loads(Path(p).read_text(encoding='utf-8-sig'))
if '--old-child' in sys.argv or '--child' in sys.argv:
    data=read(sys.argv[2]);cat=Catalog(data['config']);point=sys.argv[3]
    if point=='queued':enqueue(cat,data['request']);os._exit(77)
    perform(cat,data['request'],lambda stage:os._exit(77) if stage==point else None);raise AssertionError('exit point not reached')

fixture_spec=importlib.util.spec_from_file_location('host_fixture',R/'scripts/test-desktop-host.py');fixture=importlib.util.module_from_spec(fixture_spec);fixture_spec.loader.exec_module(fixture)
parsed=ast.parse((R/'scripts/test-local-folder-operations.py').read_text(encoding='utf-8-sig'));node=next(n for n in parsed.body if isinstance(n,ast.FunctionDef) and n.name=='setup')
home=W/'folder-conflicts';home.mkdir(exist_ok=True)
ns=dict(Path=Path,ROOT=R,WORK=home,PHASE='integration-phase36',fixture=fixture,Catalog=Catalog,ORIGIN=ORIGIN,trees=trees,sqlite3=sqlite3,uuid=uuid,os=os,json=json)
exec(compile(ast.Module(body=[node],type_ignores=[]),str(R/'scripts/test-local-folder-operations.py'),'exec'),ns)
checks=[];crashes=[];legacy=[]
def setup(action='move',replace=True):
    v=ns['setup'](action,False,replace);cat=v['cat']
    if replace:
        p=v['destination']/'target-photo.jpg';Image.new('RGB',(320,240),'purple').save(p)
        with cat.db('one',True) as c:c.execute('UPDATE afiles SET name=?,size=?,modified_at=?,width=320,height=240,comments=? WHERE id=60',(p.name,p.stat().st_size,int(p.stat().st_mtime),'original target comment'))
        v['retired']=trees.inventory(v['destination'])
    return v
def job(v):
    with v['cat'].db('one') as c:return dict(c.execute('SELECT * FROM fusion_file_operations ORDER BY id DESC LIMIT 1').fetchone())
def check(label):checks.append(label);print('PASS',label,flush=True)
def fail(v):
    try:perform(v['cat'],v['spec']);raise AssertionError('newer content must conflict')
    except FileOperationError:pass
    assert job(v)['phase']=='failed' and trees.matches(v['source'],v['original'])
    if v['replace']:assert trees.matches(v['destination'],v['retired'])
    assert not marker_path(v['cat'],'one').exists()
def faces(cat):
    with cat.db('one',True) as c:
        c.executescript('CREATE TABLE persons(id INTEGER PRIMARY KEY,name TEXT,cover_face_id INTEGER,thumbnail BLOB);CREATE TABLE faces(id INTEGER PRIMARY KEY,file_id INTEGER REFERENCES afiles(id) ON DELETE CASCADE,person_id INTEGER REFERENCES persons(id),bbox TEXT,embedding BLOB);')
        c.executescript((R/'deployment/librephotos/fusion_faces.sql').read_text())
        c.execute("INSERT INTO persons(id,name) VALUES(1,'original person')");c.execute("INSERT INTO faces(id,file_id,person_id,bbox) VALUES(1,60,1,'[0,0,1,1]')")
def mutate(cat,kind,id=60):
    with cat.db('one',True) as c:
        if kind=='caption':c.execute('UPDATE afiles SET comments=? WHERE id=?',('newer edit survives',id))
        elif kind=='favorite':c.execute('UPDATE afiles SET is_favorite=1 WHERE id=?',(id,))
        elif kind=='tag':c.execute('INSERT INTO afile_tags(file_id,tag_id) VALUES(?,1)',(id,))
        elif kind=='collection':c.execute('INSERT INTO acollections_files(collection_id,file_id,added_at) VALUES(1,?,1700000001)',(id,))
        elif kind=='capture-time':c.execute('INSERT INTO fusion_capture_time(file_id,manual_seconds,source_seconds,updated_at) VALUES(?,1720000000,1700000000,1720000000)',(id,))
        elif kind=='person':c.execute("UPDATE persons SET name='newer person name' WHERE id=1")
        elif kind=='review':c.execute('UPDATE fusion_face_state SET ignored=1 WHERE face_id=1')
        elif kind=='folder-setting':c.execute('UPDATE afolders SET is_excluded_from_search=1 WHERE id=6')
        elif kind=='parent-setting':c.execute('UPDATE afolders SET is_excluded_from_search=1 WHERE id=5')
        else:raise AssertionError(kind)

for when in ['queued','prepared']:
    for kind in ['caption','favorite','tag','collection','capture-time','person','review','folder-setting','parent-setting']:
        v=setup();cat=v['cat']
        if kind in ['person','review']:faces(cat)
        if when=='queued':enqueue(cat,v['spec']);mutate(cat,kind);fail(v)
        else:
            def injection(stage):
                if stage=='prepared':mutate(cat,kind)
            try:perform(cat,v['spec'],injection);raise AssertionError('concurrent edit must conflict')
            except FileOperationError:pass
            assert job(v)['phase']=='failed' and trees.matches(v['source'],v['original']) and trees.matches(v['destination'],v['retired']) and not marker_path(cat,'one').exists()
        with cat.db('one') as c:assert c.execute('SELECT 1 FROM afiles WHERE id=60').fetchone()
        check(when+' '+kind+' on retired target or parent conflicts and preserves originals/newer metadata')

for action in ['rename','move']:
    v=setup(action,False);cat=v['cat']
    def preserve(stage):
        if stage=='prepared':
            with cat.db('one',True) as c:
                c.execute('UPDATE afiles SET comments=?,is_favorite=1,taken_date=1720000000 WHERE id=1',('source live edit',))
                c.execute('INSERT INTO acollections_files VALUES(1,50,1700000002)')
    result=perform(cat,v['spec'],preserve)
    with cat.db('one') as c:
        row=c.execute('SELECT comments,is_favorite,taken_date,embeds FROM afiles WHERE id=1').fetchone()
        assert tuple(row)==('source live edit',1,1720000000,b'unchanged source vision vector')
        assert c.execute('SELECT 1 FROM acollections_files WHERE file_id=50').fetchone()
    assert result['task']['state']=='done' and trees.matches(v['destination'],v['original'])
    check(action+' preserves concurrent source metadata and organization by keeping original native IDs')

for action in ['delete','move_out']:
    v=setup(action,False);cat=v['cat']
    def prevent_retirement(stage):
        if stage=='prepared':mutate(cat,'caption',1)
    try:perform(cat,v['spec'],prevent_retirement);raise AssertionError('retiring changed source must conflict')
    except FileOperationError:pass
    with cat.db('one') as c:assert c.execute('SELECT comments FROM afiles WHERE id=1').fetchone()[0]=='newer edit survives'
    assert trees.matches(v['source'],v['original']) and job(v)['phase']=='failed'
    check(action+' cannot retire newer source metadata after the task was prepared')

v=setup('rename',False);v['spec']['name']='tRiP';v['destination']=v['source'].with_name('tRiP');result=perform(v['cat'],v['spec']);assert result['task']['state']=='done' and v['destination'].exists()
check('Windows case-only rename keeps same identity and does not mistake its source for a retired target')

for point in ['prepared','marked','moving','target_parked','source_parked','published','committed','done_recorded']:
    v=setup();manifest=v['home']/'new-request.json';manifest.write_text(json.dumps(v['data']))
    child=subprocess.run([sys.executable,str(Path(__file__).resolve()),'--child',str(manifest),point],capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW);assert child.returncode==77,(point,child.stderr[-1200:])
    recover(v['cat']);result=perform(v['cat'],v['spec']);assert result['task']['state']=='done' and trees.matches(v['destination'],v['original'])
    with v['cat'].db('one') as c:assert not c.execute('SELECT 1 FROM afiles WHERE id=60').fetchone()
    crashes.append(point)
check('Eight actual process exits across version3 publication/commit recover one receipt and complete directory')

if RUN_LEGACY:
    for action,replace,point,expected in [('rename',False,'queued','done'),('move',False,'published','done'),('move',True,'queued','failed'),('move',True,'published','failed'),('delete',False,'prepared','failed'),('move',True,'committed','done'),('delete',False,'committed','done')]:
        v=setup(action,replace);manifest=v['home']/'old-request.json';manifest.write_text(json.dumps(v['data']))
        child=subprocess.run([sys.executable,str(Path(__file__).resolve()),'--old-child',str(manifest),point,'--legacy-runtime-work',str(LEGACY)],capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW);assert child.returncode==77,(action,point,child.stderr[-1800:])
        old=job(v);assert 'snapshot_version' not in json.loads(old['request'])['base']
        recover(v['cat']);current=job(v);assert current['phase']==expected,(action,replace,point,current['error'])
        if expected=='failed':
            assert json.loads(current['error'])['code']=='folder_snapshot_upgrade' and trees.matches(v['source'],v['original'])
            if replace:assert trees.matches(v['destination'],v['retired'])
        elif action!='delete':assert trees.matches(v['destination'],v['original'])
        else:assert not v['source'].exists()
        assert not marker_path(v['cat'],'one').exists()
        legacy.append(dict(action=action,replace=replace,exitPoint=point,result=expected))
    check('Seven actual shipped43 process-exit journals recover safely: committed cleanup/safe moves continue; unbound destructive work restores originals and requests resubmission')
else:
    print('SKIP shipped43 legacy folder journal cases: pass --legacy-runtime-work only with an explicitly provisioned isolated legacy fixture',flush=True)

v=setup('rename',False);cat=v['cat'];enqueue(cat,v['spec'])
from fusion_file_operations import _update,read as read_receipt,_json
row=job(v);_update(cat,'one',row,'queued',plan=None,result=None,error=None)
with cat.db('one',True) as c:
    assert tuple(c.execute('SELECT plan,result,error FROM fusion_file_operations WHERE id=?',(row['id'],)).fetchone())==(None,None,None)
    c.execute("UPDATE fusion_file_operations SET plan='null',result='null',error='null' WHERE id=?",(row['id'],))
normalized=read_receipt(cat,'one',0,row['operation_id']);assert all(normalized[k] is None for k in ['plan','result','error'])
assert perform(cat,v['spec'])['task']['state']=='done'
check('Cleared optional fields use SQL NULL; actual old JSON-null fields normalize to absence without replaying a false commit')

v=setup('rename',False);cat=v['cat'];enqueue(cat,v['spec']);row=job(v);request=json.loads(row['request']);request['base']['snapshot_version']=99
import hashlib
fingerprint=hashlib.sha256(_json({k:v for k,v in request.items() if k!='operation_id'}).encode()).hexdigest()
with cat.db('one',True) as c:c.execute('UPDATE fusion_file_operations SET request=?,fingerprint=? WHERE id=?',(_json(request),fingerprint,row['id']))
with cat.state() as c:c.execute('UPDATE operation_routes SET fingerprint=? WHERE user_id=0 AND operation_id=?',(fingerprint,request['operation_id']))
fail(v);assert json.loads(job(v)['error'])['code']=='folder_snapshot_version'
check('An unknown directory-snapshot version fails before filesystem execution and preserves all original bytes')

if RUN_LEGACY:
    copy_home=W/'legacy-copy';copy_home.mkdir(exist_ok=True)
    parsed=ast.parse((R/'scripts/test-directory-copy-journal.py').read_text(encoding='utf-8-sig'));node=next(n for n in parsed.body if isinstance(n,ast.FunctionDef) and n.name=='setup')
    def sha(path):
        import hashlib
        with Path(path).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
    copy_ns=dict(R=R,W=copy_home,Path=Path,fixture=fixture,Catalog=Catalog,ORIGIN=ORIGIN,trees=trees,sqlite3=sqlite3,uuid=uuid,os=os,json=json,sha=sha)
    exec(compile(ast.Module(body=[node],type_ignores=[]),str(R/'scripts/test-directory-copy-journal.py'),'exec'),copy_ns)
    for replace,point,expected in [(False,'published','done'),(True,'queued','failed'),(True,'published','failed'),(True,'committed','done')]:
        v=copy_ns['setup'](external=True)
        if replace:v['destination'].mkdir();(v['destination']/'old-only.bin').write_bytes(b'old external copy target');v['spec']['policy']='replace'
        retired=trees.inventory(v['destination']) if replace else None
        manifest=v['home']/'old-copy-request.json';manifest.write_text(json.dumps(dict(config=v['cfg'],request=v['spec'])))
        child=subprocess.run([sys.executable,str(Path(__file__).resolve()),'--old-child',str(manifest),point,'--legacy-runtime-work',str(LEGACY)],capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW);assert child.returncode==77,(replace,point,child.stderr[-1800:])
        old=job(v);assert 'snapshot_version' not in json.loads(old['request'])['base']
        if old['plan']:assert json.loads(old['plan'])['catalog_version']==2
        recover(v['cat']);current=job(v);assert current['phase']==expected,(replace,point,current['error'])
        assert trees.matches(v['source'],v['original']) and not marker_path(v['cat'],'one').exists()
        if expected=='failed':assert json.loads(current['error'])['code']=='folder_snapshot_upgrade' and trees.matches(v['destination'],retired)
        else:assert trees.matches(v['destination'],v['original'],False)
        legacy.append(dict(action='copy',catalogVersion=2,replace=replace,exitPoint=point,result=expected))
    check('Four actual shipped43 version2 copy journals preserve source bytes, safely recover committed/safe copies and reject unbound replacement before commit')
else:
    print('SKIP shipped43 version2 copy journals: pass --legacy-runtime-work only with an explicitly provisioned isolated legacy fixture',flush=True)

report=dict(passed=True,checks=checks,actualChildExits=len(crashes)+len(legacy),newVersionCrashPoints=crashes,shipped043LegacyCases=legacy,scope=__doc__,personalWrites=False,nativeCodecs=False,nativeGui=False,physicalPhone=False)
(W/'folder-conflict-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8');print('COMPLETE',len(checks),'folder conflict/recovery checks',flush=True)
