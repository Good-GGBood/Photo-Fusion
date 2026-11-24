"""Windows watcher outage through native registration, ONNX and frozen HTTP.

A controlled disconnect closes the actual Windows watch stream. The normal
watcher thread and semantic worker entry points run against generated albums.
Requires the native semantic fixture test binary and a staged frozen runtime.
"""
import argparse
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import threading
import time
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT / 'work/phase7/watcher-outage'
NATIVE_TEST = 't_cloud::semantic_fixture::shared_semantic_real_native_fixture_service'


def digest(path):
    with path.open('rb') as source:
        return hashlib.file_digest(source, 'sha256').hexdigest()


def repository_head(workspace_root=ROOT):
    """Read only Git metadata physically contained in the isolated workspace."""
    unresolved = 'unresolved-in-isolated-source-runner'
    workspace = Path(workspace_root).resolve()
    git_entry = workspace / '.git'

    def is_link(path):
        return path.is_symlink() or getattr(path, 'is_junction', lambda: False)()

    if is_link(git_entry):
        return unresolved
    try:
        git_dir = git_entry.resolve(strict=True)
    except (OSError, RuntimeError):
        return unresolved
    if not git_dir.is_dir() or not git_dir.is_relative_to(workspace):
        return unresolved

    def contained_file(path):
        try:
            relative = path.relative_to(git_dir)
            cursor = git_dir
            for component in relative.parts:
                cursor = cursor / component
                if is_link(cursor):
                    return None
            resolved = path.resolve(strict=True)
        except (OSError, RuntimeError, ValueError):
            return None
        if not resolved.is_file() or not resolved.is_relative_to(git_dir) or not resolved.is_relative_to(workspace):
            return None
        return resolved

    def commit_id(value):
        value = value.strip()
        if len(value) not in (40, 64) or any(char not in '0123456789abcdefABCDEF' for char in value):
            return None
        return value

    head_path = contained_file(git_dir / 'HEAD')
    if head_path is None:
        return unresolved
    try:
        head = head_path.read_text(encoding='ascii').strip()
    except (OSError, UnicodeError):
        return unresolved
    if head.startswith('ref: '):
        ref = head[5:].strip()
        if not ref or Path(ref).is_absolute() or '\x00' in ref:
            return unresolved
        ref_path = contained_file(git_dir / ref)
        if ref_path is not None:
            try:
                value = commit_id(ref_path.read_text(encoding='ascii'))
            except (OSError, UnicodeError):
                value = None
            if value is not None:
                return value
        packed = contained_file(git_dir / 'packed-refs')
        if packed is None:
            return unresolved
        try:
            lines = packed.read_text(encoding='ascii').splitlines()
        except (OSError, UnicodeError):
            return unresolved
        for line in lines:
            if not line or line.startswith(('#', '^')):
                continue
            parts = line.split(' ', 1)
            if len(parts) == 2 and parts[1] == ref:
                return commit_id(parts[0]) or unresolved
        return unresolved
    return commit_id(head) or unresolved

def read_json(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def wait_for(check, label, timeout=90):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = check()
        if result:
            return result
        time.sleep(0.2)
    raise AssertionError(f'Timed out: {label}')


def picture(path, color):
    from PIL import Image
    Image.new('RGB', (420, 300), color).save(path)


def outage_child():
    import fusion_analysis as analysis
    from fusion_catalog import Catalog
    import fusion_discovery as discovery
    import fusion_discovery_registration as registration
    from fusion_watch import Hints, key, native_events

    manifest = Path(os.environ['PHOTO_FUSION_HOST_CONFIG'])
    cat = Catalog(read_json(manifest))
    lib = cat.config['libraries'][0]
    root = Path(lib['uploadPath'])
    assert digest(Path(registration.__file__)) == os.environ['FUSION_WATCH_TEST_SHA']
    online = root / 'online-check.jpg'
    missed = root / 'missed-check.jpg'
    disconnect = threading.Event()
    resume = threading.Event()

    def controlled_stream(*paths, stop_event, on_backend):
        if disconnect.is_set():
            while not resume.wait(0.1):
                if stop_event.is_set():
                    return
        with closing(native_events(*paths, stop_event=stop_event, on_backend=on_backend)) as stream:
            for event in stream:
                if disconnect.is_set() and not resume.is_set():
                    return
                yield event

    observer = Hints(watch=controlled_stream)
    original_pool = discovery.pool
    discovery.pool = lambda _owner: observer
    checks = []

    def passed(label):
        checks.append(label)
        print(f'PASS {label}', flush=True)

    def tick():
        current = Catalog(cat.config)
        analysis._automatic(current, 1)
        analysis._step(current)

    def hinted(path):
        rows, _, _ = observer.snapshot('one', limit=64)
        return any(key(row[0]) == key(path) for row in rows)

    def state():
        with cat.state() as db:
            row = db.execute("""SELECT epoch,scan_epoch,overflow,updated
                FROM discovery_candidate_state WHERE library='one'""").fetchone()
            return tuple(row) if row else None

    def photo(name, indexed=False):
        items = [item for item in cat.photos() if item['name'] == name]
        assert len(items) <= 1, f'Duplicate registration: {name}'
        if not items:
            return None
        if indexed:
            with cat.db('one') as db:
                vector = db.execute('SELECT embeds FROM afiles WHERE id=?', (items[0]['id'],)).fetchone()[0]
            if vector is None:
                return None
            assert len(vector) == 512 * 4
            return items[0], hashlib.sha256(vector).hexdigest()
        return items[0]

    def tick_until_indexed(path):
        def step():
            tick()
            return photo(path.name, indexed=True)
        return wait_for(step, f'512-dimensional index for {path.name}')

    try:
        cat.setting('native_analysis_enabled', {'one': True})
        discovery.configure(cat, {'one'})
        wait_for(lambda: observer.snapshot('one')[2], 'initial native subscription')
        assert observer.backend == 'ReadDirectoryChangesWatcher'
        picture(online, 'blue')
        wait_for(lambda: hinted(online), 'real pre-outage hint')
        online_photo, online_vector = tick_until_indexed(online)
        passed('Real Windows file hint reached native registration and the ONNX index')

        disconnect.set()
        wait_for(lambda: not observer.snapshot('one')[2] and observer.error,
                 'watcher thread detected the disconnected native stream')
        def first_sweep_done():
            tick()
            current = state()
            return current if current and current[0] == current[1] and not current[2] else None
        before = wait_for(first_sweep_done, 'first outage sweep completed')

        def old_overflow_acknowledged():
            tick()
            return observer.snapshot('one')[1] is None

        wait_for(old_overflow_acknowledged, 'semantic consumer acknowledged old overflow')
        picture(missed, 'yellow')
        tick()
        assert not hinted(missed) and photo(missed.name) is None
        assert state() == before, (before, state())
        passed('A new photo written after the first outage sweep had no notification or catalog row')

        resume.set()
        wait_for(lambda: observer.snapshot('one')[2], 'native subscription reopened', timeout=40)
        assert observer.backend == 'ReadDirectoryChangesWatcher'
        assert not hinted(missed)
        assert time.time() - before[3] < registration.RECOVERY_INTERVAL
        recovered, vector_hash = tick_until_indexed(missed)
        with cat.state() as db:
            seen = db.execute("""SELECT provenance,content_sha256,vector_key,error
                FROM analysis_seen WHERE library='one' AND file_id=?""",
                (recovered['id'],)).fetchone()
            pending = db.execute("SELECT count(*) FROM discovery_candidates WHERE library='one'").fetchone()[0]
        assert tuple(seen) == ('native-original', digest(missed), vector_hash, None)
        assert not pending
        after = state()
        assert after[:3] == (before[0] + 1, before[0] + 1, 0)
        for _ in range(3):
            tick()
            assert state() == after
        item, vector = photo(online.name, indexed=True)
        assert (item['id'], vector) == (online_photo['id'], online_vector)
        passed('One catch-up sweep registered and indexed the missed original, then went idle')
        result = {'checks': checks, 'photoUuid': recovered['uuid'], 'recoveryBeforeInterval': True}
        (manifest.parent / 'outage-result.json').write_text(json.dumps(result), encoding='utf-8')
    finally:
        resume.set()
        observer.close()
        discovery.pool = original_pool


def run(binary, runtime, home):
    sys.path.insert(0, str(ROOT / 'mobile-client/apps/backend/scripts'))
    import smoke_standalone as smoke

    native = home / 'n'
    uploads = native / 'one/upload'
    uploads.mkdir(parents=True)
    picture(uploads / 'seed.jpg', 'green')
    spec = home / 'native-spec.json'
    spec.write_text(json.dumps({
        'work': str(native), 'resources': str(ROOT / 'src-tauri/resources/models'),
    }), encoding='utf-8')
    env = {**os.environ, 'FUSION_SEMANTIC_FIXTURE': str(spec),
           'PATH': str(binary.parent.parent) + os.pathsep + os.environ['PATH']}
    app = None
    with (home / 'native.log').open('wb') as log:
        bridge = subprocess.Popen([str(binary), NATIVE_TEST, '--exact', '--ignored',
                                  '--nocapture', '--test-threads=1'],
                                  cwd=ROOT / 'src-tauri', env=env, stdout=log,
                                  stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)
        try:
            ready_path = native / 'native-ready-private.json'
            def ready():
                if bridge.poll() is not None:
                    raise AssertionError(f'Native fixture exited with code {bridge.returncode}')
                try:
                    return read_json(ready_path)
                except (FileNotFoundError, json.JSONDecodeError):
                    return None
            cfg = wait_for(ready, 'real native fixture with ONNX weights', timeout=180)
            for lib in cfg['libraries']:
                lib['database'] = lib['database'].removeprefix('\\\\?\\')
            cfg.update(secret=secrets.token_hex(32), statePath=str(home / 'host.db'),
                       currentLibrary='one', enabled=True, host='127.0.0.1',
                       ffmpeg=str(ROOT / 'src-tauri/resources/ffmpeg/ffmpeg-x86_64-pc-windows-msvc.exe'),
                       ownerScan=str(native / 'one'), ownerUpload=str(uploads))
            manifest = home / 'host-private.json'
            manifest.write_text(json.dumps(cfg), encoding='utf-8')
            layout = smoke.Layout(home / 'h')
            layout.create()
            web, *ports = smoke.free_ports(1 + len(smoke.SERVICES))
            env = smoke.app_environment(os.environ, dict(zip(smoke.SERVICES, ports, strict=True)))
            env.update(DJANGO_SETTINGS_MODULE='fusion_settings', PHOTO_FUSION_HOST_CONFIG=str(manifest),
                       FUSION_WATCH_TEST_SHA=digest(ROOT / 'deployment/librephotos/fusion_discovery_registration.py'),
                       FEATURE_FACE_DETECTION='false', FEATURE_FACE_CLUSTER='false',
                       FEATURE_IMAGE_CAPTIONING='false', FEATURE_REVERSE_GEOCODING='false',
                       FEATURE_SCENE_CLASSIFICATION='false')
            command = [str(runtime), '--data-dir', str(layout.data), '--photos', str(layout.photos)]
            code = f'import runpy; runpy.run_path({str(Path(__file__).resolve())!r})["outage_child"]()'
            with (home / 'child.log').open('wb') as child_log:
                child = subprocess.run(command + ['manage', 'shell', '-c', code],
                                       cwd=runtime.parent, env=env, stdout=child_log, stderr=subprocess.STDOUT,
                                       timeout=190, creationflags=subprocess.CREATE_NO_WINDOW)
            child_output = (home / 'child.log').read_text(encoding='utf-8', errors='replace')
            if child.returncode != 0:
                raise AssertionError(child_output[-3500:])
            result = read_json(home / 'outage-result.json')
            for check in result['checks']:
                print(f'PASS {check}', flush=True)

            app = smoke.App([str(runtime)], layout, env)
            desktop = smoke.Api(f'http://127.0.0.1:{web}')
            desktop.session.trust_env = False
            desktop.session.headers['X-Photo-Fusion-Desktop'] = cfg['secret']
            app.start(web)
            smoke.wait_ready(app, desktop)
            owner = desktop.json('GET', '/api/fusion/desktop/')['user']
            desktop.json('PATCH', f'/api/user/{owner["id"]}/',
                         json={'semantic_search_topk': 100})
            response = desktop.json('GET', '/api/photos/searchlist/', params={'search': 'a yellow photograph'})
            ids = [item['id'] for item in response['results']]
            assert response['fusion_search']['mode'] == 'semantic', response['fusion_search']
            assert ids.count(result['photoUuid']) == 1
            label = 'Authenticated frozen HTTP semantic search returned the recovered photo exactly once'
            print(f'PASS {label}', flush=True)
            result['checks'].append(label)
            return result
        finally:
            try:
                if app is not None:
                    smoke.clean_up(app)
            finally:
                if bridge.poll() is None:
                    (native / 'native.stop').touch()
                    try:
                        bridge.wait(timeout=15)
                    except subprocess.TimeoutExpired:
                        bridge.terminate()
                        bridge.wait(timeout=10)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--binary', type=Path, required=True, help='Rust test executable from cargo test --no-run')
    parser.add_argument('--runtime', type=Path, required=True, help='Staged librephotos.exe from the QA build')
    args = parser.parse_args()
    if os.name != 'nt':
        parser.error('Windows is required')
    runtime, binary = args.runtime.resolve(), args.binary.resolve()
    assert runtime.is_file() and binary.is_file()
    WORK.mkdir(parents=True, exist_ok=True)
    run_id = uuid4().hex[:8]
    # Keep the UNC-style prefix for cleanup of the native preview cache's long paths.
    work = WORK.resolve()
    work_path = str(work)
    if work_path.startswith('\\\\'):
        extended = '\\\\?\\UNC\\' + work_path[2:]
    else:
        extended = '\\\\?\\' + work_path
    with tempfile.TemporaryDirectory(prefix='we-', dir=extended) as scratch:
        home = (work / Path(scratch).name).resolve()
        assert home.parent == work
        result = run(binary, runtime, home)
    result.update(baseCommit=repository_head(),
                  nativeBinarySha256=digest(binary), runtimeModuleSha256=digest(runtime.parent / 'fusion_discovery_registration.py'),
                  controlledDisconnect=True, actualWindowsWatcher=True, actualOnnx=True, actualFrozenHttp=True)
    report = WORK / f'watch-outage-e2e-{run_id}.json'
    report.write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    print(f'COMPLETE {len(result["checks"])} Windows outage end-to-end checks. Report: {report}', flush=True)


if __name__ == '__main__':
    main()
