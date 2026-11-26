"""Real native SQLite/file execution, killed processes and recovery.

All catalogs/photos are generated under work. Companion bytes test grouping,
not MOV decoding/playback. Child-process exits are real; injected collision
and SQL failure cases are identified separately in the report.
"""
from pathlib import Path
import argparse
from fusion_test_paths import distinct_volume_root, test_phase_root
import hashlib
import importlib.util
import json
import os
import sqlite3
import struct
import subprocess
import sys
import uuid

ROOT=Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser()
parser.add_argument('--cross-volume-work',type=Path,help='Explicit external test root for a real second-volume check; omitted in isolated runs')
args,_unknown=parser.parse_known_args()
WORK=test_phase_root(ROOT, 'integration-phase9')/'execution'
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_file_plan import position,token,FileOperationError
import fusion_file_operations as operations
from fusion_file_execution import execute,marker_path
import fusion_file_io as file_io


if len(sys.argv)>1 and sys.argv[1]=='--child':
    cfg=json.loads(Path(sys.argv[2]).read_text(encoding='utf-8'));cat=Catalog(cfg)
    stop=sys.argv[4]
    def checkpoint(stage):
        if stage==stop:os._exit(77)
    row=execute(cat,'one',42,sys.argv[3],checkpoint=checkpoint)
    print(row['phase'],flush=True)
    sys.exit(0)

WORK.mkdir(parents=True,exist_ok=True)
spec=importlib.util.spec_from_file_location('native_fixture',ROOT/'scripts/test-desktop-host.py')
fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
checks=[];crashes=[]


def setup(kind='rename',paired=True,cross=False,name='Renamed.jpg'):
    directory=WORK/uuid.uuid4().hex;directory.mkdir()
    source=directory/'originals';source.mkdir();upload=directory/'upload';upload.mkdir()
    database=directory/'native.db';fixture.database(database,source,upload)
    cfg=dict(enabled=True,statePath=str(directory/'host.db'),currentLibrary='one',cachePath=str(directory/'cache'),libraries=[dict(id='one',name='Fixture',database=str(database),uploadPath=str(upload))])
    cat=Catalog(cfg);cat.save_grant(42,['one'],'one',True,dict(upload=True,edit=True,delete=True));grant=cat.grant(42)
    vector=struct.pack('<ffff',.1,.2,.3,.4)
    with cat.db('one',True) as c:c.execute('UPDATE afiles SET embeds=? WHERE id=1',(vector,))
    if paired:
        movie=source/'fixture-0.MOV';movie.write_bytes(b'generated companion bytes, not a playback fixture')
        (source/'fixture-0.AAE').write_bytes(b'Apple metadata fixture')
        (source/'fixture-0.JPG.XMP').write_bytes(b'XMP metadata fixture')
        with cat.db('one',True) as c:
            c.execute('INSERT INTO afiles(id,folder_id,name,size,file_type,created_at,modified_at,width,height) VALUES(50,1,?,?,2,1,1,320,240)',(movie.name,movie.stat().st_size))
            c.execute("UPDATE afiles SET live_photo_video_id=50,media_subtype='live_photo' WHERE id=1")
    target=source/'Target';target.mkdir()
    if cross:
        if args.cross_volume_work is None:
            raise AssertionError('cross-volume fixture requires --cross-volume-work; isolated runs skip it')
        target=distinct_volume_root(args.cross_volume_work,source)/directory.name
        target.mkdir(parents=True)
        assert source.stat().st_dev!=target.stat().st_dev
        # Three real IO chunks; JPEG plus trailing bytes remains viewable.
        with (source/'fixture-0.jpg').open('ab') as stream:stream.write(os.urandom(3*1024*1024))
        with cat.db('one',True) as c:
            value=(source/'fixture-0.jpg').stat();c.execute('UPDATE afiles SET size=?,modified_at=? WHERE id=1',(value.st_size,int(value.st_mtime)))
            c.execute("INSERT INTO albums(id,name,path,file_types,excluded_folders) VALUES(3,'Cross volume',?,7,'[]')",(str(target),))
            c.execute('INSERT INTO afolders(id,album_id,name,path) VALUES(3,3,?,?)',(target.name,str(target)))
    else:
        with cat.db('one',True) as c:c.execute('INSERT INTO afolders(id,album_id,name,path) VALUES(3,1,?,?)',(target.name,str(target)))
    if kind=='delete':
        with cat.db('one',True) as c:
            c.execute('INSERT INTO fusion_photo_state(file_id,trashed) VALUES(1,1)')
            if paired:c.execute('INSERT INTO fusion_photo_state(file_id,trashed) VALUES(50,1)')
    photo=next(p for p in cat.photos(grant,True) if p['id']==1)
    request=dict(operation_id='file-op-'+uuid.uuid4().hex,photo_id=photo['uuid'],operation=kind,base=position(cat,photo))
    if kind=='rename':request['name']=name
    elif kind=='move':request.update(target_folder=token(cat,'one',3),on_conflict='rename')
    else:request['permanent']=True
    library,row=operations.enqueue(cat,grant,42,request)
    originals={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in source.iterdir() if p.is_file()}
    manifest=directory/'manifest.json';manifest.write_text(json.dumps(cfg),encoding='utf-8')
    return dict(cat=cat,grant=grant,request=request,row=row,source=source,target=target,originals=originals,vector=vector,manifest=manifest)


def run(value,stop='never'):
    result=subprocess.run([sys.executable,str(Path(__file__)), '--child',str(value['manifest']),value['request']['operation_id'],stop],capture_output=True,text=True,encoding='utf-8',timeout=45,env=dict(os.environ,PYTHONUTF8='1'))
    assert result.returncode==(77 if stop!='never' else 0),(stop,result.stdout,result.stderr)
    if stop!='never':crashes.append(stop)
    return operations.read(value['cat'],'one',42,value['request']['operation_id'])


def verify(value,deleted=False):
    cat=value['cat'];row=operations.read(cat,'one',42,value['request']['operation_id']);assert row['phase']=='done',row
    assert not marker_path(cat,'one').exists()
    with cat.db('one') as c:
        primary=c.execute('SELECT * FROM afiles WHERE id=1').fetchone()
        if deleted:
            assert primary is None
            assert c.execute('SELECT COUNT(*) FROM afile_tags WHERE file_id=1').fetchone()[0]==0
            assert c.execute('SELECT COUNT(*) FROM acollections_files WHERE file_id=1').fetchone()[0]==0
        else:
            assert primary and primary['comments']=='fixture' and primary['embeds']==value['vector']
            assert c.execute('SELECT tag_id FROM afile_tags WHERE file_id=1').fetchone()[0]==1
            assert c.execute('SELECT collection_id FROM acollections_files WHERE file_id=1').fetchone()[0]==1
            expected_folder=3 if value['request']['operation']=='move' else 1
            assert primary['folder_id']==expected_folder
    plan=json.loads(row['plan'])
    for resource in plan['resources']:
        if deleted:
            assert not Path(resource['source']).exists() and not Path(resource['temporary']).exists()
        else:
            assert file_io.matches(resource['destination'],resource['original'],original_identity=resource['mode']=='move')
            assert not Path(resource['temporary']).exists() and not Path(resource['parked']).exists()
    # The other two generated originals are never part of this action.
    for name,digest in value['originals'].items():
        if Path(name).name in ('fixture-1.jpg','fixture-2.jpg'):assert hashlib.sha256(Path(name).read_bytes()).hexdigest()==digest
    again=operations.enqueue(cat,value['grant'],42,value['request'])[1]
    assert again['id']==row['id'] and again['phase']=='done'


def passed(name):checks.append(name);print('PASS '+name,flush=True)


for stage in ['prepared','marked','moving','parked:3','moved:3','parked:0','moved:0','committed','done_recorded']:
    value=setup();run(value,stage);run(value);verify(value)
passed('Actual killed processes recover the full native Live/AAE/XMP rename group and one receipt at nine phases')
value=setup(name='FIXTURE-0.JPG');run(value,'moved:0');run(value);verify(value)
assert (value['source']/'FIXTURE-0.JPG').name in [p.name for p in value['source'].iterdir()]
passed('Case-only Windows group rename recovers its exact requested spelling')
if args.cross_volume_work:
    for stage in ['copy_created:0','copied:0','moving','moved:0','committed','cleaned:0','done_recorded']:
        value=setup(kind='move',cross=True);run(value,stage);run(value);verify(value)
    passed('Actual distinct-volume copies recover after process exit at seven IO/SQL/cleanup phases')
else:
    print('SKIP distinct-volume process recovery: no --cross-volume-work supplied; no external volume was accessed',flush=True)
for stage in ['parked:3','parked:0','committed','cleaned:0','done_recorded']:
    value=setup(kind='delete');run(value,stage);run(value);verify(value,deleted=True)
passed('Explicit permanent deletion recovers quarantined groups without repeating deletes or resurrecting rows')

value=setup();destination=value['source']/'Renamed.jpg'
def collide(stage):
    if stage=='moving':destination.write_bytes(b'new competing destination')
row=execute(value['cat'],'one',42,value['request']['operation_id'],checkpoint=collide)
assert row['phase']=='failed' and destination.read_bytes()==b'new competing destination'
assert hashlib.sha256((value['source']/'fixture-0.jpg').read_bytes()).hexdigest()==value['originals'][str(value['source']/'fixture-0.jpg')]
assert not marker_path(value['cat'],'one').exists()
passed('Injected late destination collision restores originals and retains the competing file')

value=setup()
with value['cat'].db('one',True) as c:c.execute("CREATE TRIGGER reject_test_name BEFORE UPDATE OF name ON afiles WHEN NEW.name='Renamed.jpg' BEGIN SELECT RAISE(ABORT,'injected SQL failure'); END")
row=execute(value['cat'],'one',42,value['request']['operation_id'])
assert row['phase']=='failed' and json.loads(row['error'])['code']=='catalog_update_failed'
for name,digest in value['originals'].items():assert hashlib.sha256(Path(name).read_bytes()).hexdigest()==digest
assert not marker_path(value['cat'],'one').exists()
passed('Injected native SQL failure rolls the entire physical group back without altering original bytes')

value=setup(kind='move',cross=True) if args.cross_volume_work else None
if value is not None:
 def cancel(stage):
   if stage=='copy_created:0':
       with value['cat'].db('one',True) as c:c.execute('UPDATE fusion_file_operations SET cancel_requested=1 WHERE id=?',(value['row']['id'],))
 row=execute(value['cat'],'one',42,value['request']['operation_id'],checkpoint=cancel)
 assert row['phase']=='cancelled' and not marker_path(value['cat'],'one').exists()
 for name,digest in value['originals'].items():assert hashlib.sha256(Path(name).read_bytes()).hexdigest()==digest
 passed('Cancellation during an actual staged copy leaves all originals at their original paths')
else:
 print('SKIP cross-volume cancellation: no --cross-volume-work supplied; no external volume was accessed',flush=True)

value=setup();run(value,'done_recorded')
assert marker_path(value['cat'],'one').exists()
run(value);verify(value)
completed=value['source']/'Renamed.jpg';later=value['source']/'Later-native-rename.jpg';file_io.rename_no_replace(completed,later)
with value['cat'].db('one',True) as c:c.execute("UPDATE afiles SET name='Later-native-rename.jpg' WHERE id=1")
run(value);assert later.exists() and not completed.exists()
passed('A completed receipt never undoes a later native file rename')

report=dict(passed=True,checks=checks,actualKilledProcessCases=len(crashes),crashStages=crashes,
            controlledFailureInjections=3,separateActualVolumes=bool(args.cross_volume_work),
            skipped=['distinct-volume process recovery','cross-volume cancellation'] if args.cross_volume_work is None else [],
            personalLibraryWrites=False,
            scope='Real generated native PF SQLite catalogs, files and killed Python workers. MOV bytes test grouping only. Three identified controlled failures. No HTTP or full native UI/device claim.')
(WORK/'report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
print('PASS actual durable filesystem execution and process-restart recovery',flush=True)
