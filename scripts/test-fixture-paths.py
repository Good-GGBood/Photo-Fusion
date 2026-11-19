"""Verify explicit test-root selection without a second disk or real legacy files."""
from pathlib import Path
import os,subprocess,sys,uuid
from fusion_test_paths import distinct_volume_root,legacy_runtime_root

ROOT=Path(__file__).resolve().parents[1]
home=ROOT/'work'/('fixture-paths-'+uuid.uuid4().hex)
home.mkdir(parents=True)
legacy=home/'legacy';legacy.mkdir()
for name in ('fusion_local_files.py','fusion_local_folders.py','fusion_directory_copy.py'):
    (legacy/name).write_text('raise RuntimeError("generated legacy root selected")\n',encoding='utf-8')
(legacy/'fusion_catalog.py').write_text('class Catalog: pass\n',encoding='utf-8')
assert legacy_runtime_root(ROOT,legacy)==legacy.resolve()
for bad in (ROOT,ROOT/'scripts',ROOT/'work',home/'missing'):
    try:legacy_runtime_root(ROOT,bad)
    except (ValueError,OSError):pass
    else:raise AssertionError(('unsafe legacy root accepted',bad))
empty=home/'empty';empty.mkdir()
try:legacy_runtime_root(ROOT,empty)
except ValueError:pass
else:raise AssertionError('incomplete legacy adapters accepted')
for bad in (None,Path('relative-root'),home):
    try:distinct_volume_root(bad,ROOT)
    except ValueError:pass
    else:raise AssertionError(('same-volume or implicit cross root accepted',bad))
env=dict(os.environ,PYTHONDONTWRITEBYTECODE='1',PYTHONUTF8='1')
script=ROOT/'scripts/test-folder-conflicts.py'
result=subprocess.run([sys.executable,str(script),'--old-child','unused','unused','--legacy-runtime-work',str(legacy)],cwd=ROOT,env=env,capture_output=True,timeout=20)
assert result.returncode!=0 and b'generated legacy root selected' in result.stderr,result.stderr[-1800:]
result=subprocess.run([sys.executable,str(script),'--old-child','unused','unused'],cwd=ROOT,env=env,capture_output=True,timeout=20)
assert result.returncode==2 and b'requires --legacy-runtime-work' in result.stderr
result=subprocess.run([sys.executable,str(script),'--legacy-runtime-work',str(ROOT)],cwd=ROOT,env=env,capture_output=True,timeout=20)
assert result.returncode==2 and b'beneath this project work/' in result.stderr
print('PASS explicit generated legacy adapters selected, external/missing roots rejected, same-volume cross root rejected; no real legacy runtime or second disk accessed')
