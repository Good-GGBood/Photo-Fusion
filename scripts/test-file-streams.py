"""Real NTFS streams, C/D copy and journal recovery on generated files only."""
from pathlib import Path
import argparse,hashlib,importlib.util,json,os,subprocess,sys,uuid
from fusion_test_paths import distinct_volume_root,test_phase_root
ROOT=Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--cross-volume-work',type=Path,help='Explicit existing second-volume directory for generated fixtures')
args,_unknown=parser.parse_known_args()
REPORT=test_phase_root(ROOT,'integration-phase21');WORK=REPORT/'streams'
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_local_files import ORIGIN,perform,recover
from fusion_file_io import fingerprint,matches,stage_copy,FileChanged

if '--child' in sys.argv:
    data=json.loads(Path(sys.argv[2]).read_text(encoding='utf-8'))
    def checkpoint(stage):
        if stage==sys.argv[3]:os._exit(77)
    perform(Catalog(data['config']),data['request'],checkpoint)
    sys.exit(0)

assert os.name=='nt'
external=distinct_volume_root(args.cross_volume_work,ROOT)
WORK.mkdir(parents=True,exist_ok=True)
module=importlib.util.spec_from_file_location('fixture',ROOT/'scripts/test-desktop-host.py');fixture=importlib.util.module_from_spec(module);module.loader.exec_module(fixture)
checks=[];crashes=[]

def setup():
    home=WORK/uuid.uuid4().hex;home.mkdir();source=home/'originals';source.mkdir();upload=home/'upload';upload.mkdir();db=home/'native.db';fixture.database(db,source,upload)
    target=external/home.name;target.mkdir(parents=True)
    assert source.stat().st_dev!=target.stat().st_dev
    cfg=dict(enabled=False,statePath=str(home/'host.db'),currentLibrary='one',cachePath=str(home/'cache'),libraries=[dict(id='one',database=str(db),uploadPath=str(upload))]);cat=Catalog(cfg)
    with cat.db('one',True) as c:
        c.execute("INSERT INTO albums(id,name,path,file_types,excluded_folders) VALUES(3,'Destination',?,7,'[]')",(str(target),));c.execute('INSERT INTO afolders(id,album_id,name,path) VALUES(3,3,?,?)',(target.name,str(target)))
    path=source/'fixture-0.jpg'
    Path(str(path)+':Zone.Identifier:$DATA').write_bytes(b'[ZoneTransfer]\r\nZoneId=3\r\n')
    Path(str(path)+':分类备注:$DATA').write_bytes(b'generated named stream data\0'*90000)
    expected=fingerprint(path);assert len(expected['streams'])==2
    request=dict(origin=ORIGIN,library='one',file_id=1,file_path=str(path),action='move',operation_id=str(uuid.uuid4()),target_folder_id=3,target_path=str(target),policy='keep_both')
    data=dict(config=cfg,request=request);manifest=home/'manifest.json';manifest.write_text(json.dumps(data),encoding='utf-8')
    return dict(cat=cat,data=data,manifest=manifest,source=path,target=target/path.name,expected=expected)

value=setup();python=ROOT/'src-tauri/resources/mobile/python/python.exe';script=ROOT/'src-tauri/resources/librephotos/fusion_local_files.py'
response=subprocess.run([str(python),'-B',str(script)],input=json.dumps(value['data']).encode(),capture_output=True,check=True);assert json.loads(response.stdout)['ok'],response.stdout[-800:]
assert not value['source'].exists() and matches(value['target'],value['expected'],original_identity=False)
assert value['target'].stat().st_mtime_ns==value['expected']['mtime_ns']
checks.append('actual bundled Python and CopyFileEx C/D move preserve primary bytes, two ASCII/CJK named streams and modification time')

for stop in ['copy_created:0','copied:0','moved:0','committed','done_recorded']:
    value=setup();child=subprocess.run([sys.executable,__file__,'--child',str(value['manifest']),stop],capture_output=True);assert child.returncode==77,(stop,child.returncode,child.stderr[-400:]);recover(Catalog(value['data']['config']));assert not value['source'].exists() and matches(value['target'],value['expected'],original_identity=False);crashes.append(dict(actualProcessExitAt=stop,streamsAndPrimaryExact=True))
checks.append('five actual process exits restore or finish the same stream-preserving journal')

value=setup();child=subprocess.run([sys.executable,__file__,'--child',str(value['manifest']),'moved:0'],capture_output=True);assert child.returncode==77
edited=Path(str(value['target'])+':分类备注:$DATA');edited.write_bytes(b'new external metadata, must survive recovery')
assert recover(Catalog(value['data']['config']))==['needs_attention'];assert matches(value['source'],value['expected']);assert edited.read_bytes()==b'new external metadata, must survive recovery'
checks.append('changed destination stream after a process exit is preserved along with the original, task requires attention')

value=setup();old=value['expected'];Path(str(value['source'])+':分类备注:$DATA').write_bytes(b'changed metadata before copy');temp=value['target'].with_suffix('.partial')
try:stage_copy(value['source'],temp,old);raise AssertionError('changed source stream must fail')
except FileChanged:pass
assert value['source'].exists() and not temp.exists()
checks.append('source named-stream change is rejected before copying old content')

value=setup();legacy={k:v for k,v in value['expected'].items() if k!='streams'};assert not matches(value['source'],legacy)
checks.append('legacy plan without named-stream identity cannot delete a source that now has extra data')

from fusion_file_plan import position,same_position
value=setup();photo=value['cat'].photos(only_id=1)[0];current=position(value['cat'],photo)
assert current['stat']['device']==str(value['expected']['device']&0xffffffff)
legacy=dict(value['expected']);legacy.pop('identity');legacy['device']&=0xffffffff;legacy['inode']&=0xffffffffffffffff
assert matches(value['source'],legacy)
wrong=dict(legacy,device=legacy['device']^1);assert not matches(value['source'],wrong)
strict=dict(legacy,identity='windows-file-id-v1')
if strict['device']!=value['expected']['device']:assert not matches(value['source'],strict)
assert same_position(current,current)
changed=dict(current,incarnation='different-original');assert not same_position(changed,current)
checks.append('old phone position and old truncated fingerprints stay compatible; new OS-ID fingerprints and incarnations stay strict')

value=setup();value['target'].write_bytes(b'unrelated existing file')
try:stage_copy(value['source'],value['target'],value['expected']);raise AssertionError('existing target must survive')
except FileExistsError:pass
assert value['target'].read_bytes()==b'unrelated existing file' and matches(value['source'],value['expected'])
checks.append('native COPY_FILE_FAIL_IF_EXISTS preserves a competing destination')

# The official service has Python 3.11; the existing desktop worker has 3.13.
# A real frozen process writes/moves the plan and exits, then the real bundled
# worker recovers it. Neither interpreter imports the other's extension DLLs.
value=setup();env=os.environ.copy();env.pop('PHOTO_FUSION_HOST_CONFIG',None)
env.update(DJANGO_SETTINGS_MODULE='fusion_settings',FUSION_LOCAL_FILE_INTEROP=str(value['manifest']),
           FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',
           FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
code="import json,os; from fusion_catalog import Catalog; from fusion_local_files import perform; data=json.load(open(os.environ['FUSION_LOCAL_FILE_INTEROP'],encoding='utf-8')); perform(Catalog(data['config']),data['request'],lambda stage:os._exit(77) if stage=='moved:0' else None)"
frozen=ROOT/'src-tauri/resources/librephotos/librephotos.exe'
child=subprocess.run([str(frozen),'--data-dir',str(value['manifest'].parent/'service-data'),'--photos',str(value['source'].parent),
                      'manage','shell','-c',code],cwd=frozen.parent,env=env,capture_output=True)
(REPORT/'stream-frozen-interop.log').write_bytes(child.stdout+child.stderr)
assert child.returncode==77,(child.returncode,child.stderr[-800:])
response=subprocess.run([str(python),'-B',str(script)],input=json.dumps(dict(config=value['data']['config'],recover=True)).encode(),capture_output=True,check=True)
assert json.loads(response.stdout)['ok'],response.stdout[-700:]
assert not value['source'].exists() and matches(value['target'],value['expected'],original_identity=False)
checks.append('real frozen Python 3.11 process exit resumes via bundled Python 3.13 with original and named streams exact')

report=dict(passed=True,checks=checks,actualProcessExitRecovery=crashes,actualDifferentVolumes=True,actualBundledPython=True,generatedOnly=True,physicalDevice=False,realPowerLossTested=False)
report['actualFrozen311ToBundled313Recovery']=True
(REPORT/'file-stream-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8');print(json.dumps(dict(passed=True,checks=len(checks),actualProcessExitCases=len(crashes)),indent=2))
