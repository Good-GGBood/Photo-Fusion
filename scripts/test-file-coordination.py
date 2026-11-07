"""Real Rust/Python process-lock checks on an isolated work catalog.

Uses the same source modules as the app and service, not a simulated lock.
Pass --rustc with the configured Rust toolchain; all build files stay in work/.
"""
from pathlib import Path
import argparse
import json
import os
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--rustc', required=True)
parser.add_argument('--work', type=Path, default=ROOT/'work/integration-phase9/coordination')
args = parser.parse_args()
work = args.work.resolve()
assert work.is_relative_to((ROOT/'work').resolve()) and work != ROOT/'work'
work.mkdir(parents=True, exist_ok=True)
env = dict(os.environ, PHOTO_FUSION_TEST_WORK=str(work))
source = ROOT/'src-tauri/src/t_file_coord.rs'
tests = work/'coord-tests.exe'
subprocess.run([args.rustc, '--edition=2021', '--test', str(source), '-o', str(tests)], check=True, env=env)
subprocess.run([str(tests), '--test-threads=1'], check=True, env=env)
probe_source = work/'probe.rs'
probe_source.write_text('''#[path = '''+json.dumps(str(source).replace('\\','/'), ensure_ascii=False)+'''] mod coord;
use std::io::{self, Write};
fn main() {
 let args:Vec<String> = std::env::args().collect();
 let access=if args[2]=="scan" {coord::Access::Scan} else {coord::Access::Change};
 let guard=match coord::acquire(std::path::Path::new(&args[1]),access) {
  Ok(lock)=>lock, Err(_)=>{println!("BUSY");std::process::exit(9);}
 };
 println!("LOCKED");io::stdout().flush().unwrap();
 let mut line=String::new();io::stdin().read_line(&mut line).unwrap();
 drop(guard);println!("RELEASED");
}
''', encoding='utf-8')
probe = work/'coord-probe.exe'
subprocess.run([args.rustc, '--edition=2021', str(probe_source), '-o', str(probe)], check=True, env=env)
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_file_coord import exclusive, FileOperationBusy, lock_path
database = work/'catalog.fixture'
original = b'isolated coordination fixture, not an original photo'
database.write_bytes(original)


def start(mode):
    process = subprocess.Popen([str(probe),str(database),mode],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=env)
    assert process.stdout.readline().strip()==b'LOCKED'
    return process


def release(process):
    stdout,stderr=process.communicate(b'\n',timeout=5)
    assert process.returncode==0 and b'RELEASED' in stdout,(stdout,stderr)


def refused(mode):
    result=subprocess.run([str(probe),str(database),mode],capture_output=True,env=env,timeout=5)
    assert result.returncode==9 and result.stdout.strip()==b'BUSY',result


def python_refused():
    try:
        with exclusive(database):
            raise AssertionError('Python acquired the native process lock')
    except FileOperationBusy:
        pass


with exclusive(database):
    refused('scan');refused('change')
first=start('scan');second=start('scan')
try:
    python_refused();refused('change')
finally:
    release(first);release(second)
writer=start('change')
try:
    python_refused();refused('scan');refused('change')
finally:
    release(writer)
with exclusive(database):
    pass
writer=start('change');writer.kill();writer.communicate(timeout=5)
with exclusive(database):
    pass
assert database.read_bytes()==original
assert lock_path(database).is_file()
report=dict(passed=True,rustUnitTests=4,realCrossProcessChecks=5,platform=sys.platform,
            pythonAndRustWritersExcludeEachOther=True,scansShareButExcludeWriters=True,
            abruptProcessExitReleasesLock=True,catalogBytesUnchanged=True,
            scope='Actual Rust standard file locks and Python msvcrt/flock, real child processes; generated work fixture only.')
(work/'report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
print('PASS actual native/service coordination, simultaneous readers, competing writers and process-exit recovery',flush=True)
