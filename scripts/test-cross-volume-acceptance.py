"""Run existing real journal checks on a provisioned, empty second NTFS volume.

Only generated fixtures are used. This is process-exit recovery, not power-loss,
GUI, media decoding or phone acceptance. An UNC address alone does not prove its
network provider; the dedicated SMB harness records that separately. No downloads.
"""
from __future__ import annotations

import argparse
import ctypes
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time

from fusion_test_paths import distinct_volume_root, test_phase_root

ROOT = Path(__file__).resolve().parents[1]
SUITES = (
    ('primitives', 'test-file-io.py', 'io/report.json'),
    ('shared-file-journal', 'test-file-execution.py', 'execution/report.json'),
    ('desktop-file-journal', 'test-local-file-operations.py', 'local-file-report.json'),
    ('desktop-folder-journal', 'test-local-folder-operations.py', 'folder-report.json'),
    ('copy-journal', 'test-copy-file-journal.py', 'copy-state-report.json'),
    ('directory-copy-journal', 'test-directory-copy-journal.py', 'directory-copy-state-report.json'),
    ('ntfs-streams', 'test-file-streams.py', 'file-stream-report.json'),
)


def sha(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def plain_directory(path):
    path = Path(os.path.abspath(path))
    for ancestor in (path, *path.parents):
        if ancestor.is_symlink() or ancestor.is_junction():
            raise ValueError('Test roots must not traverse links or junctions')
    if not path.is_dir():
        raise ValueError('Provision an ordinary, empty second-volume test root first')
    return path.resolve(strict=True)


def volume(path):
    """Record actual volume identity; drive letters alone are insufficient."""
    mount = ctypes.create_unicode_buffer(32768)
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    if not kernel.GetVolumePathNameW(str(path), mount, len(mount)):
        raise ctypes.WinError(ctypes.get_last_error())
    label, filesystem = ctypes.create_unicode_buffer(261), ctypes.create_unicode_buffer(261)
    serial, maximum, flags = ctypes.c_uint32(), ctypes.c_uint32(), ctypes.c_uint32()
    if not kernel.GetVolumeInformationW(mount.value, label, len(label), ctypes.byref(serial),
                                       ctypes.byref(maximum), ctypes.byref(flags), filesystem, len(filesystem)):
        raise ctypes.WinError(ctypes.get_last_error())
    return dict(mount=mount.value, filesystem=filesystem.value, serial=f'{serial.value:08x}',
                device=path.stat().st_dev, freeBytes=shutil.disk_usage(path).free)


def isolated_environment(home, bundled):
    allowed = {'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'PROCESSOR_ARCHITECTURE',
               'PROCESSOR_IDENTIFIER', 'NUMBER_OF_PROCESSORS', 'OS', 'SYSTEMDRIVE',
               'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
               'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)'}
    env = {key: value for key, value in os.environ.items() if key.upper() in allowed}
    for name, relative in [('TEMP', 'tmp'), ('TMP', 'tmp'), ('USERPROFILE', 'home'),
                           ('APPDATA', 'home/AppData/Roaming'), ('LOCALAPPDATA', 'home/AppData/Local')]:
        path = home / relative
        path.mkdir(parents=True, exist_ok=True)
        env[name] = str(path)
    windows = Path(env['SYSTEMROOT'])
    env.update(PATH=os.pathsep.join(map(str, [bundled.parent, windows / 'System32', windows])),
               PYTHONUTF8='1', PYTHONDONTWRITEBYTECODE='1', PYTHONNOUSERSITE='1')
    return env


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cross-volume-work', required=True, type=Path)
    parser.add_argument('--phase', default='integration-phase80')
    parser.add_argument('--timeout', type=int, default=240, help='Seconds per suite, including child workers')
    args = parser.parse_args()
    if os.name != 'nt':
        raise ValueError('This acceptance entry requires Windows NTFS')
    if args.timeout <= 0:
        raise ValueError('A positive per-suite deadline is required')
    # Validate every boundary before creating test files or starting workers.
    external = plain_directory(args.cross_volume_work)
    distinct_volume_root(external, ROOT)
    if any(external.iterdir()):
        raise ValueError('Second-volume root must be empty; never reuse unknown contents')
    source_volume, target_volume = volume(ROOT), volume(external)
    if source_volume['filesystem'] != 'NTFS' or target_volume['filesystem'] != 'NTFS':
        raise ValueError('This entry verifies NTFS named streams and requires two NTFS volumes')
    if source_volume['serial'] == target_volume['serial']:
        raise ValueError('Two different actual volume identities are required')
    if source_volume['freeBytes'] < 512 * 1024**2 or target_volume['freeBytes'] < 128 * 1024**2:
        raise ValueError('Not enough headroom for bounded generated fixtures')
    previous = os.environ.get('FUSION_TEST_PHASE')
    try:
        os.environ['FUSION_TEST_PHASE'] = args.phase
        work = test_phase_root(ROOT, 'integration-phase80')
    finally:
        if previous is None:
            os.environ.pop('FUSION_TEST_PHASE', None)
        else:
            os.environ['FUSION_TEST_PHASE'] = previous
    if work.exists():
        raise ValueError('Choose a fresh phase number to preserve previous receipts')
    plain_directory(work.parent)
    bundled = ROOT / 'src-tauri/resources/mobile/python/python.exe'
    if not bundled.is_file():
        raise ValueError('Use the already staged desktop Python; no automatic installation')
    work.mkdir()
    (external / '.photo-fusion-generated-qa.json').write_text(
        json.dumps(dict(phase=args.phase, generatedOnly=True)), encoding='utf-8')
    host_python = Path(sys.executable)
    env = isolated_environment(work / 'profile', bundled)
    env.update(FUSION_TEST_PHASE=args.phase, FUSION_FOLDER_PHASE=args.phase, FUSION_TEST_MOTION_FIELDS='1')
    tracked_inputs = sorted((ROOT / 'deployment/librephotos').glob('*.py'))
    tracked_inputs += [ROOT / 'src-tauri/src/t_sqlite.rs', bundled,
                       ROOT / 'scripts/fusion_test_paths.py', ROOT / 'scripts/test-desktop-host.py', Path(__file__)]
    tracked_inputs += [ROOT / 'scripts' / filename for _, filename, _ in SUITES]
    report = dict(passed=False, sourceVolume=source_volume, targetVolume=target_volume,
                  phase=args.phase, driverPythonVersion=sys.version, driverPythonSha256=sha(host_python),
                  bundledPython=str(bundled.relative_to(ROOT)), bundledPythonSha256=sha(bundled),
                  inputs={str(p.relative_to(ROOT)).replace('\\', '/'): sha(p) for p in tracked_inputs},
                  suites=[], generatedOnly=True, credentialsInherited=False,
                  targetAddressKind='UNC' if str(external).startswith('\\\\') else 'local',
                  scope='Real different-volume NTFS IO and production source journal; host Python drives child exits, '
                        'desktop file/folder suites also invoke the bundled Python worker; '
                        'synthetic media metadata, no power-loss/native GUI/phone claim; '
                        'network provider and share withdrawal require separate recorded evidence')
    result = work / 'cross-volume-report.json'
    try:
        for name, filename, receipt in SUITES:
            command = [str(host_python), '-B', str(ROOT / 'scripts' / filename),
                       '--cross-volume-work', str(external)]
            started = time.monotonic()
            with (work / (name + '.log')).open('xb') as stream:
                child = subprocess.Popen(command, cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                                         stdout=stream, stderr=subprocess.STDOUT,
                                         creationflags=subprocess.CREATE_NO_WINDOW)
                try:
                    code = child.wait(timeout=args.timeout)
                except subprocess.TimeoutExpired:
                    subprocess.run(['taskkill', '/PID', str(child.pid), '/T', '/F'],
                                   capture_output=True, check=False)
                    child.wait(timeout=20)
                    code = 124
            entry = dict(name=name, script=filename, exitCode=code,
                         seconds=round(time.monotonic()-started, 2), log=name+'.log')
            report['suites'].append(entry)
            print(json.dumps(entry), flush=True)
            if code:
                raise RuntimeError(f'{name} failed; inspect retained {name}.log')
            data = json.loads((work / receipt).read_text(encoding='utf-8'))
            if not data.get('passed') or data.get('skipped'):
                raise AssertionError(f'{name}: missing success or skipped cross-volume gates')
            entry.update(receipt=receipt, receiptSha256=sha(work / receipt),
                         checks=len(data['checks']))
            if 'separateActualVolumes' in data and not data['separateActualVolumes']:
                raise AssertionError('Cross-volume suite must report actual separate volumes')
        for relative, expected in report['inputs'].items():
            if sha(ROOT / relative) != expected:
                raise AssertionError('Input changed while acceptance was running: ' + relative)
        report['passed'] = True
    finally:
        result.write_text(json.dumps(report, indent=2)+'\n', encoding='utf-8')
    print('PASS cross-volume acceptance; report:', result, flush=True)


if __name__ == '__main__':
    main()
