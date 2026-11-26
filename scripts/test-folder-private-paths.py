"""Real NTFS directory move with a valid source and a private name past MAX_PATH.

Only generated work files and an explicitly provisioned second-volume root are
used. The optional staged legacy adapters reproduce the pre-fix cleanup error.
"""
from pathlib import Path
import argparse,importlib.util,json,os,sqlite3,sys,uuid
from fusion_test_paths import distinct_volume_root,legacy_runtime_root,test_phase_root

ROOT=Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--cross-volume-work',required=True,type=Path)
parser.add_argument('--legacy-runtime-root',type=Path)
args=parser.parse_args()
if os.name!='nt':raise ValueError('Windows NTFS acceptance required')
external=distinct_volume_root(args.cross_volume_work,ROOT)
runtime=legacy_runtime_root(ROOT,args.legacy_runtime_root) if args.legacy_runtime_root else ROOT/'deployment/librephotos'
sys.path.insert(0,str(runtime))
from fusion_catalog import Catalog
from fusion_local_files import ORIGIN,perform
from fusion_file_execution import marker_path
import fusion_folder_io as trees
import fusion_file_io as files

work=test_phase_root(ROOT,'integration-phase85')
home=work/('private-'+uuid.uuid4().hex[:8]);home.mkdir(parents=True)
# The source and its fixture filenames remain below 260 characters; only the
# executor-owned sibling name crosses the boundary, on every checkout depth.
padding=232-len(str(home))-1
if padding<1:raise ValueError('Checkout is too deep for this bounded source fixture')
parent=home/('p'*padding);parent.mkdir()
source=parent/'Trip';source.mkdir()
assert len(str(parent))==232 and len(str(source/'fixture-0.JPG.XMP'))<260
upload=home/'upload';upload.mkdir()
target=external/home.name;target.mkdir()
database=home/'catalog.db'
loader=importlib.util.spec_from_file_location('generated_fixture',ROOT/'scripts/test-desktop-host.py')
fixture=importlib.util.module_from_spec(loader);loader.loader.exec_module(fixture)
fixture.database(database,source,upload)
# The shared fixture imports current host helpers. Keep lazy journal imports
# pinned to the selected adapter set when exercising the legacy negative case.
sys.path.insert(0,str(runtime))
(source/'fixture-0.MOV').write_bytes(b'generated paired movie bytes, not a decoding fixture')
(source/'fixture-0.JPG.XMP').write_bytes(b'generated sidecar')
(source/'Empty').mkdir()
Path(str(source)+':notes').write_bytes(b'generated directory stream')
Path(str(source/'fixture-0.jpg')+':notes').write_bytes(b'generated photo stream')
with sqlite3.connect(database) as c:
    c.execute("INSERT INTO albums(id,name,path,file_types,excluded_folders) VALUES(3,'Target',?,7,'[]')",(str(target),))
    c.execute("INSERT INTO afolders(id,album_id,name,path) VALUES(3,3,'Target',?)",(str(target),))
config=dict(enabled=False,statePath=str(home/'host.db'),cachePath=str(home/'cache'),currentLibrary='one',
            libraries=[dict(id='one',database=str(database),uploadPath=str(upload))])
cat=Catalog(config)
spec=dict(origin=ORIGIN,scope='folder',library='one',folder_id=1,folder_path=str(source),
          action='move',operation_id=str(uuid.uuid4()),target_folder_id=3,target_album_id=3,
          target_path=str(target),policy='keep_both')
original=trees.inventory(source)
points=[]
value=perform(cat,spec,points.append)
for name in ('fusion_local_files','fusion_local_folders','fusion_folder_io'):
    assert Path(sys.modules[name].__file__).resolve().parent==runtime.resolve(),name
assert value['task']['state']=='done',value
assert trees.matches(target/source.name,original,False)
assert not os.path.lexists(files._native_path(source))
with cat.db('one') as c:
    rows=c.execute('SELECT phase,plan FROM fusion_file_operations').fetchall()
assert len(rows)==1 and rows[0]['phase']=='done'
plan=json.loads(rows[0]['plan'])
remaining={key:os.path.lexists(files._native_path(plan[key])) for key in ('temporary','parked','backup')}
report=dict(passed=not any(remaining.values()),sourceLength=len(str(source)),
            privateCleanupLength=len(plan['parked']),remainingPrivatePaths=remaining,
            checkpoints=points,generatedOnly=True,separateActualVolumes=True,
            legacyAdapters=args.legacy_runtime_root is not None)
(home/'report.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
print(json.dumps(report),flush=True)
assert len(plan['parked'])>260
assert not any(remaining.values()),'Completed move retained an executor-owned long-path directory'
assert 'cleanup_parked' in points and any(p.startswith('file_cleaned:') for p in points)
assert not marker_path(cat,'one').exists()
# A replay observes the same completed receipt and does not repeat IO.
assert perform(Catalog(config),spec)['task']['state']=='done'
print('PASS private long-path cleanup, streams, original bytes and idempotent completion',flush=True)
