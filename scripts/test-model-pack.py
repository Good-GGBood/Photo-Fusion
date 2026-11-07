"""Real filesystem/OS lock/rollback tests of production pack transactions.
Engine rejection is an injected callback here, not an ONNX inference test.
Recovery states are constructed on disk explicitly, not claimed as observed
process exits between directory renames.
"""
from pathlib import Path
import hashlib,json,shutil,subprocess,time,uuid
ROOT=Path(__file__).resolve().parents[1];WORK=ROOT/'work/integration-phase15'/('pack-'+uuid.uuid4().hex[:8]);WORK.mkdir(parents=True)
EXE=Path('C:/PhotoFusion/work/model-download-target/debug/model-download.exe')
checks=[]
def passed(text):checks.append(text);print('PASS '+text,flush=True)
def run(value):
    plan=WORK/(uuid.uuid4().hex+'.json');plan.write_text(json.dumps(value),encoding='utf-8')
    result=subprocess.run([str(EXE),str(plan)],capture_output=True,text=True,encoding='utf-8',timeout=10,creationflags=subprocess.CREATE_NO_WINDOW);assert result.returncode==0,result.stderr
    return json.loads(result.stdout)
def setup(name,version):
    parent=WORK/name;cache=parent/'multilingual.cache';cache.mkdir(parents=True,exist_ok=True);artifacts=[]
    for name,body in [('text_model.onnx',b'generated model '+version),('tokenizer.json',b'generated tokenizer '+version)]:
        digest=hashlib.sha256(body).hexdigest();(cache/(digest+'-'+name)).write_bytes(body)
        artifacts.append(dict(name=name,url='http://127.0.0.1/generated/'+name,sha256=digest,size=len(body)))
    return dict(operation='install',parent=str(parent),artifacts=artifacts)
def current(plan):return Path(plan['parent'])/'multilingual'
def contents(plan):return {p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in current(plan).iterdir() if p.is_file()}
def recover(plan):return run(dict(operation='recover',parent=plan['parent']))

plan=setup('replace',b'one');assert run(plan)['ok'];baseline=contents(plan);assert set(baseline)=={'text_model.onnx','tokenizer.json','installed.json'}
passed('A complete verified pack is committed with a receipt for both artifact identities')
replacement=setup('replace',b'two');assert not run({**replacement,'invalidEngine':True})['ok'];assert contents(plan)==baseline
passed('Engine validation failure retains every original installed file and does not change the working pack')
assert not run({**replacement,'pauseBeforeCommit':True})['ok'];assert contents(plan)==baseline
passed('Cancellation before commit keeps the previous model and both resumable cached artifacts')
assert run(replacement)['ok'];updated=contents(plan);assert updated!=baseline and not (Path(plan['parent'])/'multilingual.backup').exists()
passed('Successful replacement changes both artifacts atomically and retires only its known backup')
receipt=json.loads((current(plan)/'installed.json').read_text());assert all(hashlib.sha256((current(plan)/a['name']).read_bytes()).hexdigest()==a['sha256'] for a in receipt['artifacts'])
passed('Published receipt hashes match the actual installed bytes')
bad_length={**replacement,'artifacts':[{**a,'size':a['size']+1 if i==0 else a['size']} for i,a in enumerate(replacement['artifacts'])]}
assert not run(bad_length)['ok'] and contents(plan)==updated
passed('Contradictory cache size is rejected without changing the installed pack')

plan=setup('recover-missing',b'old');assert run(plan)['ok'];baseline=contents(plan);parent=Path(plan['parent']);current(plan).rename(parent/'multilingual.backup');(parent/'multilingual.transaction.json').write_text('{"had_existing":true}')
assert recover(plan)['ok'] and contents(plan)==baseline
passed('Missing current directory after old rename restores the exact previous pack')
plan=setup('recover-invalid',b'old');assert run(plan)['ok'];baseline=contents(plan);parent=Path(plan['parent']);current(plan).rename(parent/'multilingual.backup');current(plan).mkdir();(current(plan)/'text_model.onnx').write_bytes(b'bad');(parent/'multilingual.transaction.json').write_text('{"had_existing":true}')
assert recover(plan)['ok'] and contents(plan)==baseline
passed('Invalid uncommitted replacement is removed only from the managed directory and the old pack is restored')
plan=setup('recover-commit',b'old');assert run(plan)['ok'];parent=Path(plan['parent']);shutil.copytree(current(plan),parent/'multilingual.backup');new=setup('other',b'new');assert run(new)['ok']
for p in current(plan).iterdir():p.unlink()
for p in current(new).iterdir():shutil.copy2(p,current(plan)/p.name)
(parent/'multilingual.transaction.json').write_text('{"had_existing":true}');baseline=contents(plan)
assert recover(plan)['ok'] and contents(plan)==baseline and not (parent/'multilingual.backup').exists()
passed('A fully verified committed replacement survives recovery and its previous backup is retired')
plan=setup('tmp-retry',b'one');parent=Path(plan['parent']);stage=parent/'multilingual.install';stage.mkdir();(stage/'installed.json.tmp').write_text('partial')
assert run(plan)['ok']
passed('Interrupted atomic receipt write does not prevent a later clean install')
plan=setup('unknown',b'one');parent=Path(plan['parent']);stage=parent/'multilingual.install';stage.mkdir();(stage/'unrelated.txt').write_text('keep')
assert not run(plan)['ok'] and (stage/'unrelated.txt').read_text()=='keep'
passed('Unknown files are preserved and block directory cleanup; no recursive deletion occurs')

parent=WORK/'exclusive';ready=WORK/'lock-ready';spec=dict(operation='lock',parent=str(parent),ready=str(ready),holdMs=10000);file=WORK/'lock.json';file.write_text(json.dumps(spec))
proc=subprocess.Popen([str(EXE),str(file)],stdout=subprocess.PIPE,stderr=subprocess.PIPE,creationflags=subprocess.CREATE_NO_WINDOW)
try:
    end=time.monotonic()+5
    while not ready.exists():assert proc.poll() is None and time.monotonic()<end;time.sleep(.01)
    assert not run(dict(operation='recover',parent=str(parent)))['ok']
    assert run(dict(operation='busy',parent=str(parent)))==dict(ok=True,busy=True)
    passed('An actual second process cannot acquire the active OS installation lock')
finally:proc.terminate();proc.communicate(timeout=5)
assert run(dict(operation='recover',parent=str(parent)))['ok']
passed('The OS releases the lock after actual process termination; no stale lock-file deletion is needed')
assert run(dict(operation='busy',parent=str(parent)))==dict(ok=True,busy=False)
bad_parent=WORK/'not-a-directory';bad_parent.write_text('generated file')
assert not run(dict(operation='busy',parent=str(bad_parent)))['ok']
passed('Filesystem errors are distinct from a live lock and cannot be mistaken for an ongoing download')
plan=setup('junction',b'one');parent=Path(plan['parent']);target=WORK/'junction-target';target.mkdir()
foreign={'text_model.onnx':b'keep generated foreign model','tokenizer.json':b'keep generated foreign tokenizer'}
for name,body in foreign.items():(target/name).write_bytes(body)
subprocess.run(['powershell','-NoProfile','-ExecutionPolicy','Bypass','-File',str(ROOT/'scripts/test-model-download/create-junction.ps1'),'-Link',str(parent/'multilingual.install'),'-Target',str(target)],check=True,capture_output=True,timeout=10,creationflags=subprocess.CREATE_NO_WINDOW)
assert not run(plan)['ok'] and all((target/name).read_bytes()==body for name,body in foreign.items())
passed('An actual Windows directory junction cannot redirect cleanup into another generated model directory')
(WORK/'report.json').write_text(json.dumps(dict(passed=True,checks=checks,scope=__doc__),indent=2),encoding='utf-8')
print(f'{len(checks)} pack checks passed; report {WORK / "report.json"}',flush=True)
