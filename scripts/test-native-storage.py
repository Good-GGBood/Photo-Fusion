"""Run the pinned native storage guard tests using generated project work only.

This checks the production storage implementation shared by 0.66.0/0.66.1;
it does not drive the desktop backup/restore dialogs or migrate user profiles.
"""
from pathlib import Path
import argparse
import hashlib
import json
import os
import shutil
import stat
import subprocess
import time

ROOT = Path(__file__).resolve().parents[1]
NATIVE_TREE = '493c040538deb8770bf794bd077ee9932dc7221e'
BINARY_SHA256 = '1bdba08d75a3b0965f1b0da817cf43e494910bb0a6fcd777046d74e064a8b20a'
TESTS = [
    't_storage::migration_tests::checkpoint_rejects_busy_database_then_copies_committed_data',
    't_storage::migration_tests::copy_failure_keeps_source_and_cleanup_failure_is_reported',
    't_storage::migration_tests::migration_waits_for_connections_and_reopens_admission',
]


def owned(path):
    path = Path(os.path.abspath(path))
    boundary = ROOT / 'work'
    if path == boundary or not path.is_relative_to(boundary):
        raise ValueError('Use a new generated directory under project work only')
    for parent in (path, *path.parents):
        try:
            metadata = parent.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(metadata.st_mode) or getattr(metadata, 'st_file_attributes', 0) & 0x400:
            raise ValueError('Linked work paths are protected')
        if parent == boundary:
            break
    return path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--binary', type=Path, required=True)
    parser.add_argument('--work', type=Path, required=True)
    args = parser.parse_args()
    binary = owned(args.binary)
    with binary.open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
    if digest != BINARY_SHA256:
        raise ValueError('Native test executable differs from the recorded implementation')
    git = shutil.which('git') or str(Path.home() / '.cache/codex-runtimes/codex-primary-runtime/dependencies/native/git/cmd/git.exe')
    tree = subprocess.check_output([git, 'rev-parse', 'HEAD:src-tauri/src'], cwd=ROOT, text=True).strip()
    dirty = subprocess.check_output([git, 'status', '--porcelain', '--', 'src-tauri/src'], cwd=ROOT, text=True).strip()
    if tree != NATIVE_TREE or dirty:
        raise ValueError('Native implementation differs from the pinned test executable')
    work = owned(args.work)
    if work.exists():
        raise ValueError('Use a fresh evidence directory')
    work.mkdir(parents=True)
    temporary = work / 'temp'
    temporary.mkdir()
    env = dict(os.environ, TEMP=str(temporary), TMP=str(temporary))
    command = [str(binary), 't_storage::migration_tests', '--nocapture', '--test-threads=1']
    started = time.monotonic()
    result = subprocess.run(command, cwd=ROOT, env=env, capture_output=True, timeout=120)
    (work / 'stdout.log').write_bytes(result.stdout)
    (work / 'stderr.log').write_bytes(result.stderr)
    output = result.stdout.decode('utf-8', errors='replace')
    passed = result.returncode == 0 and all(f'test {name} ... ok' in output for name in TESTS) and '3 passed; 0 failed' in output
    report = dict(passed=passed, nativeBinaryVersion='0.66.0', currentDesktopVersion='0.66.1',
                  nativeImplementationTree=tree, nativeBinarySha256=digest, productionStorageImplementationUnchanged=True,
                  generatedTemporaryDataOnly=True, exitCode=result.returncode, seconds=round(time.monotonic()-started, 2),
                  tests=TESTS, desktopBackupRestoreUi=False, actualLibraryLocationMigration=False,
                  sourcePhotosOrPersonalProfilesOpened=False, credentialsIncluded=False)
    (work / 'report.json').write_text(json.dumps(report, indent=2)+'\n', encoding='utf-8', newline='\n')
    print(json.dumps(report), flush=True)
    if not passed:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
