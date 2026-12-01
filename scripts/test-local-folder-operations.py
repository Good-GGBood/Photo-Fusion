"""Generated-only real folder journal / C-D volumes / process-exit recovery.

Unknown files, empty directories, native photo identity and NTFS named streams
belong to the same transaction. Controlled process exits are not power loss.
"""
from pathlib import Path
import argparse
from fusion_test_paths import distinct_volume_root
import hashlib,importlib.util,json,os,sqlite3,subprocess,sys,uuid
ROOT=Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser()
parser.add_argument('--cross-volume-work',type=Path,help='Explicit external test root for a real second-volume check; omitted in isolated runs')
args,_unknown=parser.parse_known_args()
PHASE=os.environ.get('FUSION_FOLDER_PHASE','integration-phase22')
assert __import__('re').fullmatch(r'integration-phase\d+',PHASE)
REPORT=ROOT/'work'/PHASE;REPORT.mkdir(parents=True,exist_ok=True)
WORK=REPORT/'folders';WORK.mkdir(parents=True,exist_ok=True)
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_local_files import perform,recover,enqueue,ORIGIN
from fusion_file_execution import marker_path
import fusion_file_execution as execution
import fusion_folder_io as trees
from fusion_file_plan import FileOperationError

# Diagnose real fixture filesystem failures without changing their result.
_original_error=execution._error
def fixture_error(error):
    import traceback
    with (REPORT/'fixture-errors.log').open('a',encoding='utf-8') as log:
        log.write(repr(error)+'\n'+traceback.format_exc()+'\n')
    return _original_error(error)
execution._error=fixture_error

if len(sys.argv)>1 and sys.argv[1]=='--child':
    value=json.loads(Path(sys.argv[2]).read_text(encoding='utf-8'))
    perform(Catalog(value['config']),value['request'],lambda stage:os._exit(77) if stage==sys.argv[3] else None)
    sys.exit(0)

if len(sys.argv)>1 and sys.argv[1]=='--blocking-child':
    import time
    value=json.loads(Path(sys.argv[2]).read_text(encoding='utf-8'))
    home=Path(sys.argv[2]).parent
    def checkpoint(stage):
        if stage=='moving':
            (home/'lock-ready').write_text('actual folder task holds native OS lock',encoding='utf-8')
            deadline=time.monotonic()+25
            while not (home/'lock-release').exists():
                if time.monotonic()>deadline:raise TimeoutError('fixture lock wait expired')
                time.sleep(.05)
    perform(Catalog(value['config']),value['request'],checkpoint)
    sys.exit(0)

module=importlib.util.spec_from_file_location('folder_fixture',ROOT/'scripts/test-desktop-host.py')
fixture=importlib.util.module_from_spec(module);module.loader.exec_module(fixture)
checks=[];crashes=[]

def fixture_timestamps(root):
    # SMB can briefly report attributes from before the last child was created.
    # Set known times after fixture writes, before recording rollback baselines.
    timestamp=1_700_000_000_000_000_000
    for node in list(root.rglob('*'))+[root]:
        assert not node.is_symlink() and not node.is_junction()
        os.utime(node,ns=(timestamp,timestamp))
        assert node.stat().st_mtime_ns==timestamp


def setup(action='rename',cross=False,replace=False,root=False):
    home=WORK/uuid.uuid4().hex;home.mkdir();base=home/'originals';base.mkdir();upload=home/'upload';upload.mkdir()
    database=home/'catalog.db';fixture.database(database,base,upload)
    source=base/'Trip';source.mkdir();deep=source/'深层';deep.mkdir();(deep/'Empty').mkdir();(source/'Empty').mkdir()
    (base/'fixture-0.jpg').rename(source/'fixture-0.jpg')
    (source/'fixture-0.MOV').write_bytes(b'generated motion companion')
    (source/'fixture-0.AAE').write_bytes(b'generated Apple edit metadata')
    (source/'fixture-0.JPG.XMP').write_bytes(b'generated extended metadata')
    (source/'unindexed.data').write_bytes(b'not an indexed media file')
    (deep/'note.txt').write_bytes(b'not indexed, must travel with the entire folder')
    if cross:
        with (source/'unindexed.data').open('ab') as f:f.write(os.urandom(2*1024*1024))
    if os.name=='nt':
        for path in (source,deep,source/'fixture-0.jpg'):
            with open(str(path)+':中文备注','wb') as f:f.write(b'preserved named stream'*101)
    target=home/'Target'
    if cross:
        if args.cross_volume_work is None:
            raise AssertionError('cross-volume fixture requires --cross-volume-work; isolated runs skip it')
        target=distinct_volume_root(args.cross_volume_work,source)/('folder-journal' if PHASE=='integration-phase22' else 'folder-journal-'+PHASE)/home.name/'Target'
    target.mkdir(parents=True)
    with sqlite3.connect(database) as c:
        c.execute('INSERT INTO afolders(id,album_id,name,path) VALUES(3,1,?,?)',(source.name,str(source)))
        c.execute('INSERT INTO afolders(id,album_id,name,path) VALUES(4,1,?,?)',(deep.name,str(deep)))
        c.execute('UPDATE afiles SET folder_id=3,live_photo_video_id=50,embeds=? WHERE id=1',(b'unchanged source vision vector',))
        c.execute('INSERT INTO afiles(id,folder_id,name,size,file_type,created_at,modified_at) VALUES(50,3,?,?,2,1,1)',('fixture-0.MOV',(source/'fixture-0.MOV').stat().st_size))
        c.execute("INSERT INTO albums(id,name,path,file_types,excluded_folders) VALUES(3,'Target',?,7,'[]')",(str(target),))
        c.execute("INSERT INTO afolders(id,album_id,name,path) VALUES(5,3,'Target',?)",(str(target),))
    if root:source=base
    config=dict(enabled=False,statePath=str(home/'host.db'),currentLibrary='one',cachePath=str(home/'cache'),libraries=[dict(id='one',database=str(database),uploadPath=str(upload))])
    cat=Catalog(config)
    spec=dict(origin=ORIGIN,scope='folder',library='one',folder_path=str(source),folder_id=1 if root else 3,
              action=action,operation_id=str(uuid.uuid4()))
    if action=='rename':spec['name']='旅程 Renamed'
    elif action in ('move','move_out'):
        spec.update(target_path=str(target),policy='replace' if replace else 'keep_both')
        if action=='move':spec.update(target_folder_id=5,target_album_id=3)
        else:
            with cat.db('one',True) as c:c.execute('DELETE FROM afolders WHERE id=5');c.execute('DELETE FROM albums WHERE id=3')
    destination=source.with_name(spec['name']) if action=='rename' else target/source.name
    if replace:
        destination.mkdir();(destination/'old-only.txt').write_bytes(b'old destination bytes until commit')
        (destination/'OldEmpty').mkdir()
        with cat.db('one',True) as c:
            c.execute('INSERT INTO afolders(id,album_id,name,path) VALUES(6,3,?,?)',(source.name,str(destination)))
            c.execute('INSERT INTO afiles(id,folder_id,name,size,file_type) VALUES(60,6,?,1,1)',('missing-old-photo.jpg',))
    fixture_timestamps(source)
    if replace:fixture_timestamps(destination)
    original=trees.inventory(source)
    with cat.db('one') as c:version=c.execute('SELECT value FROM fusion_photo_versions WHERE file_id=1').fetchone()
    data=dict(config=config,request=spec);manifest=home/'input.json';manifest.write_text(json.dumps(data),encoding='utf-8')
    return dict(home=home,source=source,destination=destination,original=original,manifest=manifest,data=data,cat=cat,spec=spec,version=version[0] if version else 0,root=root,replace=replace)

def verify(v):
    with v['cat'].db('one') as c:
        jobs=c.execute('SELECT phase,result,plan FROM fusion_file_operations WHERE user_id=0').fetchall()
        assert len(jobs)==1 and jobs[0]['phase']=='done',[dict(r) for r in jobs]
        if v['spec']['action'] in ('delete','move_out'):
            assert not c.execute('SELECT 1 FROM afiles WHERE id IN (1,50)').fetchone()
            assert not c.execute('SELECT 1 FROM afolders WHERE id=?',(v['spec']['folder_id'],)).fetchone()
        else:
            assert c.execute('SELECT embeds FROM afiles WHERE id=1').fetchone()[0]==b'unchanged source vision vector'
            assert c.execute('SELECT COUNT(*) FROM afile_tags WHERE file_id=1').fetchone()[0]==1
            assert c.execute('SELECT COUNT(*) FROM acollections_files WHERE file_id=1').fetchone()[0]==1
            version=c.execute('SELECT value FROM fusion_photo_versions WHERE file_id=1').fetchone()[0];assert version>v['version']
            path=c.execute('SELECT path FROM afolders WHERE id=?',(v['spec']['folder_id'],)).fetchone()[0];assert Path(path)==v['destination']
            if v['root']:
                root_path=Path(c.execute('SELECT path FROM albums WHERE id=1').fetchone()[0])
                assert root_path==(v['destination'] if v['spec']['action']=='rename' else v['source'])
                if v['spec']['action']=='move':
                    assert c.execute('SELECT COUNT(*) FROM afolders WHERE album_id=1').fetchone()[0]==0
                    assert c.execute('SELECT album_id FROM afolders WHERE id=1').fetchone()[0]==3
        if v['replace']:assert not c.execute('SELECT 1 FROM afiles WHERE id=60').fetchone()
    if v['spec']['action']!='delete':
        assert trees.matches(v['destination'],v['original'],json.loads(jobs[0]['plan'])['mode']=='move'),str(v['destination'])
        assert not any(p.name.startswith('.photofusion-') for p in v['destination'].rglob('*'))
    if os.path.normcase(v['source'])!=os.path.normcase(v['destination']) or v['spec']['action']=='delete':
        assert not v['source'].exists(),str(v['source'])
    assert not marker_path(v['cat'],'one').exists()
    plan=json.loads(jobs[0]['plan'])
    for key in ('temporary','parked','backup'):
        assert not trees.lexists(plan[key]),(key,plan[key])

if '--native-fixture' in sys.argv or '--interop-fixture' in sys.argv:
    cross='--interop-fixture' in sys.argv
    value=setup('move' if cross else 'rename',cross)
    name='interop' if cross else 'native-runner'
    parent=REPORT
    (parent/(name+'-input.json')).write_text(json.dumps(value['data']),encoding='utf-8')
    expected={k:value[k] for k in ['original','data','version','root','replace']}
    expected.update(source=str(value['source']),destination=str(value['destination']))
    (parent/(name+'-expected.json')).write_text(json.dumps(expected,indent=2),encoding='utf-8')
    print('Prepared fresh generated directory fixture:',name)
    sys.exit(0)

cases=[('rename',False,False,False),('move',False,False,False),('move',False,True,False),('move_out',False,False,False),('delete',False,False,False),('rename',False,False,True)]
if args.cross_volume_work:
    cases[2:2]=[('move',True,False,False),('move',True,True,False)]
    cases.insert(4,('move_out',True,False,False))
else:
    print('SKIP distinct-volume local folder operations: no --cross-volume-work supplied; no external volume was accessed',flush=True)
for action,cross,replace,root in cases:
    print('RUN',action,'cross',cross,'replace',replace,'root',root,flush=True)
    value=setup(action,cross,replace,root)
    run=subprocess.run([str(ROOT/'src-tauri/resources/mobile/python/python.exe'),'-B',str(ROOT/'deployment/librephotos/fusion_local_files.py')],input=json.dumps(value['data']).encode(),capture_output=True)
    reply=json.loads(run.stdout);assert run.returncode==0 and reply['ok'],(reply,run.stderr[-400:])
    verify(value)
    replay=perform(value['cat'],value['spec']);assert replay['task']['state']=='done'
    checks.append(dict(action=action,crossVolume=cross,replace=replace,albumRoot=root,actualBundledPython=True))

if '--basic' not in sys.argv:
    root_cases=[('move',False),('move_out',False),('delete',False)]
    if args.cross_volume_work:root_cases.extend([('move',True),('move_out',True)])
    for action,cross in root_cases:
        value=setup(action,cross,root=True)
        perform(value['cat'],value['spec']);verify(value)
        with value['cat'].db('one') as c:
            roots=[Path(row[0]) for row in c.execute('SELECT path FROM albums')]
            assert all(not roots[a].is_relative_to(roots[b]) and not roots[b].is_relative_to(roots[a]) for a in range(len(roots)) for b in range(a))
        checks.append(dict(case='whole registered root transfer keeps configured source and prevents overlapping roots',action=action,crossVolume=cross))

if '--basic' not in sys.argv:
    value=setup('move',bool(args.cross_volume_work))
    import stat
    os.chmod(value['source']/ 'fixture-0.jpg',stat.S_IREAD);os.chmod(value['source'],stat.S_IREAD)
    value['original']=trees.inventory(value['source'])
    perform(value['cat'],value['spec']);verify(value)
    assert (value['destination']/'fixture-0.jpg').lstat().st_file_attributes&1 and value['destination'].lstat().st_file_attributes&1
    checks.append(dict(case='read-only file and directory attributes survive move; only checked retired originals are made writable for cleanup',crossVolume=bool(args.cross_volume_work)))

    value=setup('move',bool(args.cross_volume_work))
    for rel in list(value['original']['files']):
        target=value['source']/rel;assert target.resolve().is_relative_to(WORK.resolve());target.unlink()
    with value['cat'].db('one',True) as c:c.execute('DELETE FROM afiles WHERE folder_id IN (3,4)')
    value['original']=trees.inventory(value['source'])
    result=perform(value['cat'],value['spec']);assert result['task']['state']=='done'
    assert trees.matches(value['destination'],value['original'],False) and not value['source'].exists()
    checks.append(dict(case='entirely empty nested directories and directory named streams move with the journal',crossVolume=bool(args.cross_volume_work)))

    value=setup();value['spec']['name']='trip';value['destination']=value['source'].with_name('trip')
    perform(value['cat'],value['spec']);verify(value)
    assert value['destination'].name in [p.name for p in value['destination'].parent.iterdir()]
    checks.append(dict(case='case-only directory rename keeps exact requested spelling'))

    value=setup();value['spec']['name']='trip'
    with value['cat'].db('one',True) as c:c.execute("CREATE TRIGGER fail_path BEFORE UPDATE OF path ON afolders BEGIN SELECT RAISE(ABORT,'controlled fixture rollback'); END")
    try:perform(value['cat'],value['spec']);raise AssertionError('controlled SQL error must be reported')
    except FileOperationError:pass
    assert trees.matches(value['source'],value['original'])
    assert value['source'].name in [p.name for p in value['source'].parent.iterdir()]
    checks.append(dict(case='case-only SQL rollback restores original directory spelling and all resources'))

    value=setup('move',bool(args.cross_volume_work),True);old=trees.inventory(value['destination'])
    with value['cat'].db('one',True) as c:c.execute("CREATE TRIGGER fail_path BEFORE UPDATE OF path ON afolders BEGIN SELECT RAISE(ABORT,'controlled fixture rollback'); END")
    try:perform(value['cat'],value['spec']);raise AssertionError('SQL commit failure must be reported')
    except FileOperationError:pass
    assert trees.matches(value['source'],value['original']) and trees.matches(value['destination'],old)
    checks.append(dict(case='replace SQL failure restores incoming and complete old target directory',crossVolume=bool(args.cross_volume_work)))

    value=setup('move')
    def collision(stage):
        if stage=='prepared':value['destination'].mkdir();(value['destination']/'competing.txt').write_bytes(b'external unrelated bytes')
    try:perform(value['cat'],value['spec'],collision);raise AssertionError('late collision must be reported')
    except FileOperationError:pass
    assert trees.matches(value['source'],value['original']) and (value['destination']/'competing.txt').read_bytes()==b'external unrelated bytes'
    checks.append(dict(case='late foreign directory creation never overwrites competing content'))

    value=setup('move',False,True);old=trees.inventory(value['destination'])
    def replacement_collision(stage):
        if stage=='source_parked':value['destination'].mkdir();(value['destination']/'competing.txt').write_bytes(b'new independent target')
    try:perform(value['cat'],value['spec'],replacement_collision);raise AssertionError('replacement collision must be reported')
    except FileOperationError:pass
    assert trees.matches(value['source'],value['original'])
    with value['cat'].db('one') as c:job=c.execute('SELECT phase,plan FROM fusion_file_operations').fetchone()
    assert job['phase']=='needs_attention' and trees.matches(json.loads(job['plan'])['backup'],old)
    assert (value['destination']/'competing.txt').read_bytes()==b'new independent target'
    checks.append(dict(case='replace rollback collision preserves original, full old backup and competing destination for review'))

    value=setup('move',bool(args.cross_volume_work))
    def modified_source(stage):
        if stage=='committed':
            value['source'].mkdir(exist_ok=True)
            (value['source']/'new-after-commit.txt').write_bytes(b'new source content retained')
    result=perform(value['cat'],value['spec'],modified_source)
    assert bool(result['result']['warnings'])==bool(args.cross_volume_work)
    assert (value['source']/'new-after-commit.txt').read_bytes()==b'new source content retained'
    if not args.cross_volume_work:
        assert set(p.name for p in value['source'].iterdir())=={'new-after-commit.txt'}
    assert trees.matches(value['destination'],value['original'],False)
    checks.append(dict(case='new source contents after commit stay intact beside the verified destination',crossVolume=bool(args.cross_volume_work)))

    for change in ('wrong-album','own-descendant','backup-root'):
        value=setup('move')
        if change=='wrong-album':value['spec']['target_album_id']=1
        elif change=='own-descendant':value['spec'].update(target_path=str(value['source']/'深层'),target_folder_id=4,target_album_id=1)
        else:value['spec'].update(folder_path=value['data']['config']['libraries'][0]['uploadPath'],folder_id=2)
        try:perform(value['cat'],value['spec']);raise AssertionError('invalid scope must be rejected')
        except FileOperationError:pass
        assert trees.matches(value['source'],value['original'])
    checks.append(dict(case='wrong album, own descendant and configured backup root are rejected before IO'))

    if args.cross_volume_work:
        value=setup('move',True)
        child=subprocess.run([sys.executable,__file__,'--child',str(value['manifest']),'published'],capture_output=True);assert child.returncode==77
        (value['destination']/'unindexed.data').write_bytes(b'external update after publish')
        recover(value['cat'])
        with value['cat'].db('one') as c:assert c.execute('SELECT phase FROM fusion_file_operations').fetchone()[0]=='needs_attention'
        assert trees.matches(value['source'],value['original']) and (value['destination']/'unindexed.data').read_bytes()==b'external update after publish'
        checks.append(dict(case='changed published copy after real process exit retains both trees and requires review',crossVolume=True))
    else:
        print('SKIP changed published cross-volume copy: no distinct-volume fixture supplied',flush=True)

    value=setup('move');enqueue(value['cat'],value['spec'])
    with value['cat'].state() as c:c.execute('DELETE FROM operation_routes')
    assert recover(value['cat'])==['cancelled'];assert trees.matches(value['source'],value['original'])
    checks.append(dict(case='an unregistered imported directory job cannot execute disk instructions'))

    value=setup('move',bool(args.cross_volume_work));value['data']['config']['enabled']=True;value['cat'].config['enabled']=True
    value['manifest'].write_text(json.dumps(value['data']),encoding='utf-8')
    value['cat'].save_grant(7,['one'],'one',True,dict(upload=True,edit=True,delete=False))
    from fusion_file_operations import enqueue as phone_enqueue
    from fusion_file_plan import position
    from fusion_file_execution import execute
    from fusion_file_coord import FileOperationBusy
    photo=value['cat'].photos(only_id=1)[0]
    request=dict(operation_id='phone-folder-concurrency-'+uuid.uuid4().hex,photo_id=photo['uuid'],operation='rename',name='Phone-Late.jpg',base=position(value['cat'],photo))
    _,phone_job=phone_enqueue(value['cat'],value['cat'].grant(7),7,request)
    child=subprocess.Popen([sys.executable,__file__,'--blocking-child',str(value['manifest'])],stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    import time
    deadline=time.monotonic()+12
    try:
        while not (value['home']/'lock-ready').exists():
            assert child.poll() is None and time.monotonic()<deadline,'actual folder worker did not reach held lock'
            time.sleep(.05)
        try:execute(value['cat'],'one',7,phone_job['operation_id']);raise AssertionError('phone job must wait for actual folder lock')
        except FileOperationBusy:pass
    finally:
        (value['home']/'lock-release').write_text('resume fixture',encoding='utf-8')
        output,error=child.communicate(timeout=20)
    assert child.returncode==0,(child.returncode,error[-700:])
    verify(value)
    result=execute(value['cat'],'one',7,phone_job['operation_id'])
    if args.cross_volume_work:
        assert result['phase']=='failed' and json.loads(result['error'])['code']=='fusion_file_conflict',result
        assert not (value['destination']/'Phone-Late.jpg').exists()
    else:
        # The phone position binds folder ID + physical file identity. A same-
        # volume folder move preserves both, so the queued rename stays valid.
        assert result['phase']=='done',result
        moved=value['cat'].photos(only_id=1)[0]
        assert moved['name']=='Phone-Late.jpg' and moved['folder_id']==photo['folder_id']
        assert moved['incarnation']==photo['incarnation']
        assert (value['destination']/'Phone-Late.jpg').is_file()
        assert not (value['destination']/'fixture-0.jpg').exists()
        with value['cat'].db('one') as c:
            assert c.execute('SELECT embeds FROM afiles WHERE id=1').fetchone()[0]==b'unchanged source vision vector'
            assert c.execute('SELECT count(*) FROM afile_tags WHERE file_id=1').fetchone()[0]==1
    checks.append(dict(case='real process lock defers phone rename; preserved identity follows same-volume folder move, distinct-volume identity changes conflict',crossVolume=bool(args.cross_volume_work)))

    crash_cases=[
        ('rename',False,False,['prepared','marked','moving','source_parked','published','committed','done_recorded']),
        ('move',False,False,['prepared','marked','moving','source_parked','published','committed','done_recorded']),
        ('move',False,True,['target_parked','source_parked','published','committed','done_recorded']),
        ('move_out',False,False,['published','committed']),
        ('delete',False,False,['source_parked','committed','file_cleaned:0','directory_cleaned:0']),
    ]
    if args.cross_volume_work:
        crash_cases.extend([
            ('move',True,False,['directory_created:0','copy_created:0','copied:0','moving','published','committed','cleanup_parked','file_cleaned:0','directory_cleaned:0','done_recorded']),
            ('move',True,True,['target_parked','published','committed','file_cleaned:0']),
            ('move_out',True,False,['copy_created:0','published','committed']),
        ])
    else:
        print('SKIP distinct-volume folder crash recovery: no --cross-volume-work supplied; no external volume was accessed',flush=True)
    for action,cross,replace,stops in crash_cases:
        for stop in stops:
            print('EXIT',action,cross,replace,stop,flush=True)
            value=setup(action,cross,replace)
            child=subprocess.run([sys.executable,__file__,'--child',str(value['manifest']),stop],capture_output=True)
            assert child.returncode==77,(action,cross,replace,stop,child.returncode,child.stderr[-600:])
            recover(Catalog(value['data']['config']));verify(value)
            crashes.append(dict(action=action,crossVolume=cross,replace=replace,actualProcessExitAt=stop))

report=dict(passed=True,checks=checks,actualProcessExitRecovery=crashes,actualBundledPython=True,generatedOnly=True,physicalDevice=False,realPowerLossTested=False,separateActualVolumes=bool(args.cross_volume_work),skipped=[] if args.cross_volume_work else ['distinct-volume local folder operations','distinct-volume folder crash recovery'])
(REPORT/'folder-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
print(json.dumps(dict(passed=True,checks=len(checks),actualProcessExits=len(crashes)),indent=2))
