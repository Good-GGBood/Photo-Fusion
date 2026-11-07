"""Generated-only folder recycle, field ownership and real process-exit tests."""
from pathlib import Path
import hashlib,importlib.util,json,os,sqlite3,subprocess,sys,uuid
ROOT=Path(__file__).resolve().parents[1]
WORK=ROOT/'work/integration-phase23/recycle';WORK.mkdir(parents=True,exist_ok=True)
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_local_files import perform,enqueue,recover,ORIGIN
from fusion_folder_recycle import list_groups,active_ids
from fusion_file_execution import marker_path
from fusion_file_plan import FileOperationError,folder,token
spec=importlib.util.spec_from_file_location('fixture',ROOT/'scripts/test-desktop-host.py');fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)

def setup():
    home=WORK/uuid.uuid4().hex;home.mkdir();source=home/'Originals';source.mkdir();upload=home/'Uploads';upload.mkdir()
    db=home/'catalog.db';fixture.database(db,source,upload)
    trip=source/'Trip';trip.mkdir();(trip/'Empty').mkdir();(trip/'note.txt').write_bytes(b'generated unindexed sidecar')
    for i in (0,1):(source/f'fixture-{i}.jpg').rename(trip/f'fixture-{i}.jpg')
    with sqlite3.connect(db) as c:
        c.execute("INSERT INTO afolders(id,album_id,name,path) VALUES(3,1,'Trip',?)",(str(trip),))
        c.execute("INSERT INTO afolders(id,album_id,name,path) VALUES(4,1,'Empty',?)",(str(trip/'Empty'),))
        c.execute('UPDATE afiles SET folder_id=3,embeds=? WHERE id IN(1,2)',(b'preserved vision vector',))
    config=dict(statePath=str(home/'host.db'),cachePath=str(home/'cache'),currentLibrary='one',enabled=False,libraries=[dict(id='one',database=str(db),uploadPath=str(upload))])
    cat=Catalog(config)
    return dict(home=home,source=source,trip=trip,db=db,cat=cat,config=config)

def request(v,action='trash',identifier=3,group=None):
    value=dict(scope='folder_recycle',origin=ORIGIN,library='one',action=action,operation_id=str(uuid.uuid4()))
    if action=='trash':
        with v['cat'].db('one') as c:path=c.execute('SELECT path FROM afolders WHERE id=?',(identifier,)).fetchone()[0]
        value.update(folder_id=identifier,folder_path=path)
    else:value['group_id']=group
    return value

def run(v,**kwargs):return perform(v['cat'],request(v,**kwargs))['result']
def states(v):
    with v['cat'].db('one') as c:return dict(c.execute('SELECT a.id,COALESCE(p.trashed,0) FROM afiles a LEFT JOIN fusion_photo_state p ON p.file_id=a.id'))
def settrash(v,identifier,value):
    with v['cat'].db('one',True) as c:
        c.execute('INSERT OR IGNORE INTO fusion_photo_state(file_id) VALUES(?)',(identifier,))
        c.execute('UPDATE fusion_photo_state SET trashed=?,trashed_at=CASE WHEN ? THEN 100 ELSE NULL END WHERE file_id=?',(value,value,identifier))
def expect_failure(fn):
    try:fn()
    except FileOperationError:return
    raise AssertionError('expected a checked refusal')
def owned(v):
    with v['cat'].db('one') as c:
        return [c.execute(sql).fetchall() for sql in ('SELECT id,folder_id,name,embeds FROM afiles ORDER BY id','SELECT * FROM afile_tags','SELECT * FROM acollections_files')]
def bytes_digest(v):return {p.relative_to(v['source']).as_posix():hashlib.sha256(p.read_bytes()).hexdigest() for p in v['source'].rglob('*') if p.is_file()}
checks=[]
def check(name):checks.append(name);print('PASS '+name,flush=True)

if '--child' in sys.argv:
    data=json.loads(Path(sys.argv[2]).read_text(encoding='utf-8'))
    perform(Catalog(data['config']),data['request'],lambda stage:os._exit(77) if stage==sys.argv[3] else None)
    sys.exit(0)

v=setup();before=owned(v);content=bytes_digest(v);g=run(v)['group_id']
assert states(v)=={1:1,2:1,3:0} and owned(v)==before and bytes_digest(v)==content
assert list_groups(v['cat'],'one')[0]['restorable_photos']==2
expect_failure(lambda:folder(v['cat'],None,token(v['cat'],'one',3)))
assert run(v,action='restore',group=g)['photos']==2 and states(v)=={1:0,2:0,3:0} and not list_groups(v['cat'],'one')
assert owned(v)==before and bytes_digest(v)==content and (v['trip']/'Empty').is_dir()
check('normal recycle/restore retains native IDs, tags, vectors, collections, unknown files and empty directories; phone move target hidden')

v=setup();settrash(v,1,1);g=run(v)['group_id'];settrash(v,2,0);settrash(v,2,1)
assert run(v,action='restore',group=g)['photos']==0 and states(v)=={1:1,2:1,3:0}
check('group undo preserves previously trashed photos and later individual restore/re-trash')
v=setup();g=run(v)['group_id']
with v['cat'].db('one',True) as c:c.execute("UPDATE afiles SET comments='a later phone caption',is_favorite=1 WHERE id=1")
assert run(v,action='restore',group=g)['photos']==2
with v['cat'].db('one') as c:assert c.execute('SELECT comments,is_favorite FROM afiles WHERE id=1').fetchone()[:]==('a later phone caption',1)
check('unrelated metadata edit does not prevent restoration or get overwritten')
v=setup();g=run(v)['group_id'];settrash(v,1,0)
with v['cat'].db('one') as c:assert 3 not in active_ids(c)
assert states(v)=={1:0,2:1,3:0} and run(v,action='restore',group=g)['photos']==1
old=request(v,action='restore',group=g);run(v);assert perform(v['cat'],old)['result']['unchanged'] and states(v)=={1:1,2:1,3:0}
check('individual restore opens hierarchy; old group replay cannot undo a newer recycle cycle')
v=setup();g=run(v,identifier=4)['group_id'];assert list_groups(v['cat'],'one')[0]['active'];run(v,action='restore',group=g)
check('empty directory supports recycle and restore without photo rows')
v=setup();inner=run(v)['group_id'];outer=run(v,identifier=1)['group_id'];run(v,action='restore',group=outer)
assert states(v)=={1:1,2:1,3:0};run(v,action='restore',group=inner);assert states(v)=={1:0,2:0,3:0}
check('nested groups restore independently without resurrecting previously recycled child photos')
v=setup();g=run(v)['group_id'];new=v['trip']/'Later';new.mkdir();(new/'new.jpg').write_bytes((v['trip']/'fixture-0.jpg').read_bytes())
with v['cat'].db('one',True) as c:
    c.execute("INSERT INTO afolders(id,album_id,name,path) VALUES(5,1,'Later',?)",(str(new),))
    c.execute("INSERT INTO afiles(id,folder_id,name,file_type,size) VALUES(20,5,'new.jpg',1,100)")
assert states(v)[20]==1 and run(v,action='restore',group=g)['photos']==3 and states(v)[20]==0
check('native insertion triggers automatically recycle newly scanned photos inside an active directory')
v=setup();g=run(v)['group_id'];original=v['trip']/'fixture-0.jpg';gone=original.with_suffix('.unavailable');original.rename(gone)
expect_failure(lambda:run(v,action='restore',group=g));assert states(v)=={1:1,2:1,3:0};gone.rename(original)
assert run(v,action='restore',group=g)['photos']==2
check('unavailable original leaves entire group and all metadata unchanged until reconnect')
v=setup();r=request(v);enqueue(v['cat'],r)
with v['cat'].db('one',True) as c:c.execute("UPDATE afiles SET name='external-rename.jpg' WHERE id=1")
expect_failure(lambda:perform(v['cat'],r));assert states(v)=={1:0,2:0,3:0}
check('stale queued catalog identities are refused before changing any trash state')
v=setup();r=request(v);_,job=enqueue(v['cat'],r)
with v['cat'].db('one',True) as c:c.execute('UPDATE fusion_file_operations SET cancel_requested=1 WHERE id=?',(job['id'],))
expect_failure(lambda:perform(v['cat'],r));assert not list_groups(v['cat'],'one') and states(v)=={1:0,2:0,3:0}
check('queued cancellation leaves originals and group state unchanged')
v=setup();r=request(v);marker_path(v['cat'],'one').write_text('{}',encoding='utf-8')
expect_failure(lambda:perform(v['cat'],r));assert states(v)=={1:0,2:0,3:0}
with v['cat'].db('one') as c:assert c.execute('SELECT phase FROM fusion_file_operations').fetchone()[0]=='queued'
marker_path(v['cat'],'one').unlink();recover(v['cat']);assert states(v)=={1:1,2:1,3:0}
check('existing physical recovery barrier leaves soft recycle queued, then shared recovery finishes it')

crashes=[]
for action in ('trash','restore'):
    for stage in ('recycle_begin','recycle_group','recycle_photo','recycle_before_commit','recycle_committed'):
        if action=='restore' and stage=='recycle_group':continue
        v=setup();group=run(v)['group_id'] if action=='restore' else None;r=request(v,action=action,group=group)
        manifest=v['home']/'request.json';manifest.write_text(json.dumps(dict(config=v['config'],request=r)),encoding='utf-8')
        child=subprocess.run([sys.executable,'-B',str(Path(__file__)), '--child',str(manifest),stage],capture_output=True)
        assert child.returncode==77,(action,stage,child.returncode,child.stderr[-900:])
        before_recovery=states(v);expected={1:int(action=='restore'),2:int(action=='restore'),3:0}
        if stage!='recycle_committed':assert before_recovery==expected,(action,stage,before_recovery)
        recover(v['cat']);assert states(v)=={1:int(action=='trash'),2:int(action=='trash'),3:0}
        crashes.append(dict(action=action,stage=stage,actualProcessExit=77))
check('nine actual child-process exits roll back partial SQL or retain one committed receipt; restart recovery completes once')

v=setup();g=run(v)['group_id'];purge=dict(origin=ORIGIN,scope='folder',library='one',action='delete',folder_id=3,folder_path=str(v['trip']),operation_id=str(uuid.uuid4()),expected_recycle_group_id=g)
settrash(v,1,0);expect_failure(lambda:perform(v['cat'],purge));assert v['trip'].is_dir() and states(v)[1]==0
check('stale whole-directory permanent deletion is refused after individual restoration')

v=setup();g=run(v)['group_id'];purge=dict(origin=ORIGIN,scope='folder',library='one',action='delete',folder_id=3,folder_path=str(v['trip']),operation_id=str(uuid.uuid4()),expected_recycle_group_id=g)
perform(v['cat'],purge);assert not v['trip'].exists() and states(v)=={3:0}
check('explicit current recycled group permanent deletion uses the existing durable directory engine')

v=setup();g=run(v)['group_id'];purge=dict(origin=ORIGIN,scope='folder',library='one',action='delete',folder_id=3,folder_path=str(v['trip']),operation_id=str(uuid.uuid4()),expected_recycle_group_id=g)
def restore_during_io(stage):
    if stage=='source_parked':settrash(v,1,0)
expect_failure(lambda:perform(v['cat'],purge,restore_during_io))
assert v['trip'].is_dir() and (v['trip']/'fixture-0.jpg').is_file() and states(v)=={1:0,2:1,3:0}
assert not marker_path(v['cat'],'one').exists()
check('individual restore after physical staging aborts stale permanent deletion and rolls the whole directory back')
v=setup();r=request(v)
with v['cat'].db('one',True) as c:c.execute("CREATE TRIGGER fail_recycle BEFORE UPDATE OF trashed ON fusion_photo_state WHEN NEW.file_id=2 BEGIN SELECT RAISE(ABORT,'generated SQL failure'); END")
expect_failure(lambda:perform(v['cat'],r));assert states(v)=={1:0,2:0,3:0} and not list_groups(v['cat'],'one')
check('actual SQLite failure rolls back every member, marker and group without deleting originals')
v=setup();g=run(v)['group_id'];r=request(v,action='restore',group=g);enqueue(v['cat'],r)
with v['cat'].state() as c:c.execute("DELETE FROM operation_routes WHERE operation_id=?",('desktop-folder-recycle-'+r['operation_id'],))
expect_failure(lambda:perform(v['cat'],r));assert states(v)=={1:1,2:1,3:0}
check('imported or untrusted host receipt cannot replay a directory restoration')
v=setup();g=run(v)['group_id'];old=v['trip'];old.rename(old.with_name('retained-old-directory'));old.mkdir()
expect_failure(lambda:run(v,action='restore',group=g));assert states(v)=={1:1,2:1,3:0}
purge=dict(origin=ORIGIN,scope='folder',library='one',action='delete',folder_id=3,folder_path=str(old),operation_id=str(uuid.uuid4()),expected_recycle_group_id=g)
(old/'unrelated.txt').write_bytes(b'new unrelated directory')
expect_failure(lambda:perform(v['cat'],purge));assert (old/'unrelated.txt').read_bytes()==b'new unrelated directory'
check('a new directory at the old path cannot inherit the old group identity')
report=dict(passed=True,checks=checks,actualProcessExits=crashes,generatedOnly=True,physicalPhoneTested=False)
(WORK.parent/'recycle-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
print('PASS all',len(checks),'groups and',len(crashes),'actual process exits')
