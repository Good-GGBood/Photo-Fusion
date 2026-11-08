"""Exercise packaged LibrePhotos Python and native watcher with generated data."""
from pathlib import Path
import argparse
import os
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]


def child():
    from fusion_watch import Hints, key

    directory = Path(os.environ['FUSION_WATCH_QA_ROOT'])
    hints = Hints()
    try:
        hints.configure({'one': [str(directory)]})
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline and not hints.snapshot('one')[2]:
            time.sleep(.05)
        assert hints.snapshot('one')[2], 'watch registration failed'
        target = directory / '隔离通知.txt'
        target.write_text('generated', encoding='utf-8')
        while time.monotonic() < deadline:
            rows, overflow, healthy = hints.snapshot('one')
            if healthy and any(key(row[0]) == key(target) for row in rows):
                hints.ack('one', rows, overflow)
                break
            time.sleep(.05)
        else:
            raise AssertionError('native event was not delivered')
        assert hints.backend == 'ReadDirectoryChangesWatcher', hints.backend
        paths = [str(directory / f'pending-{n}.jpg') for n in range(40)]
        hints.changed([(1, path) for path in paths])
        seen = set()
        for batch in range(3):
            rows, _, _ = hints.snapshot('one', 16)
            seen.update(key(row[0]) for row in rows)
            hints.changed([(1, str(directory / f'new-{batch}.jpg'))])
        assert {key(path) for path in paths} <= seen
        print('FROZEN_WATCH_QA_PASS', flush=True)
    finally:
        hints.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--exe', required=True, type=Path)
    args = parser.parse_args()
    exe = args.exe.resolve()
    (ROOT / 'work').mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='frozen-watch-', dir=ROOT / 'work') as temporary:
        home = Path(temporary)
        photos = home / 'photos'
        photos.mkdir()
        env = os.environ.copy()
        env.pop('PHOTO_FUSION_HOST_CONFIG', None)
        env.update(DJANGO_SETTINGS_MODULE='librephotos.settings.standalone', FUSION_WATCH_QA_ROOT=str(photos))
        code = f"import runpy; runpy.run_path({str(Path(__file__).resolve())!r})['child']()"
        result = subprocess.run([str(exe), '--data-dir', str(home / 'data'), '--photos', str(photos),
                                 'manage', 'shell', '-c', code], cwd=exe.parent, env=env,
                                capture_output=True, timeout=180, creationflags=subprocess.CREATE_NO_WINDOW)
        output = (result.stdout + result.stderr).decode('utf-8', errors='replace')
        if result.returncode != 0 or 'FROZEN_WATCH_QA_PASS' not in output:
            raise AssertionError(f'frozen watcher failed ({result.returncode}): {output[-4000:]}')
        print('PASS packaged frozen Python, actual Windows watcher and fair bounded hint rotation')


if __name__ == '__main__':
    main()
