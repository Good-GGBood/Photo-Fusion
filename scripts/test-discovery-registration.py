"""Generated-files-only checks for the durable notification registration queue."""
from pathlib import Path
import argparse
import hashlib
import importlib.util
import json
import os
import subprocess
import sys
import uuid
from unittest.mock import patch

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT / 'work/phase5/discovery-registration'
sys.path.insert(0, str(ROOT / 'deployment/librephotos'))

fixture_spec = importlib.util.spec_from_file_location(
    'semantic_state_fixture', ROOT / 'scripts/test-semantic-jobs.py')
fixture = importlib.util.module_from_spec(fixture_spec)
fixture_spec.loader.exec_module(fixture)
fixture.W = WORK

from fusion_catalog import Catalog
from fusion_native import NativeUnavailable
from fusion_watch import Hints, key
import fusion_discovery_registration as registration


def candidate_count(cat):
    with cat.state() as db:
        return db.execute('SELECT count(*) FROM discovery_candidates').fetchone()[0]


def observer_for(root):
    observer = Hints()
    normalized = key(root)
    observer.roots = {'one': (normalized,)}
    observer.watched = (normalized,)
    observer.ready = True
    return observer


def child(manifest):
    config = json.loads(manifest.read_text(encoding='utf-8'))
    cat = Catalog(config)

    def committed_then_exit(_config, action, payload):
        assert action == 'discovery_register'
        source = Path(next(lib for lib in config['libraries'] if lib['id'] == payload['library'])['database'])
        import sqlite3
        with sqlite3.connect(source) as db:
            folder = db.execute('SELECT id FROM afolders WHERE album_id=? ORDER BY id LIMIT 1',
                                (payload['album_id'],)).fetchone()[0]
            name = Path(payload['relative_path']).name
            db.execute('''INSERT OR IGNORE INTO afiles(
                folder_id,name,size,file_type,created_at,modified_at,taken_date,width,height,last_scan_time)
                VALUES (?,?,1,1,1,1,1,20,20,1)''', (folder, name))
        os._exit(79)

    registration.process(cat, {'one'}, committed_then_exit, now=301)
    raise AssertionError('child did not exit')


def main():
    WORK.mkdir(parents=True, exist_ok=True)
    checks = []

    def passed(label):
        checks.append(label)
        print('PASS', label, flush=True)

    cat, _, work = fixture.setup()
    root = work / 'originals'
    incoming = root / '通知-新照片.jpg'
    Image.new('RGB', (64, 48), 'gold').save(incoming)
    observer = observer_for(root)
    observer.changed([(1, str(incoming))])
    calls = []

    def native(_config, action, payload):
        calls.append((action, payload))
        return {'state': 'inserted', 'id': 42}

    assert registration.automatic(cat, observer, {'one'}, native, now=100) == ['observed']
    assert candidate_count(cat) == 1 and not calls
    restarted = Catalog(cat.config)
    assert registration.process(restarted, {'one'}, native, now=101) == ['inserted']
    assert candidate_count(restarted) == 0
    assert calls[0][0] == 'discovery_register'
    assert calls[0][1]['relative_path'] == incoming.name
    assert len(calls[0][1]['sha256']) == 64
    passed('A notification is persisted, requires a separate stable pass, and survives a fresh Catalog before native registration')

    cat, _, work = fixture.setup()
    root = work / 'originals'
    changing = root / '仍在写入.jpg'
    Image.new('RGB', (40, 30), 'red').save(changing)
    observer = observer_for(root)
    observer.changed([(1, str(changing))])
    calls.clear()
    assert registration.automatic(cat, observer, {'one'}, native, now=200) == ['observed']
    Image.new('RGB', (80, 50), 'blue').save(changing)
    assert registration.process(cat, {'one'}, native, now=201) == ['observed'] and not calls
    assert registration.process(cat, {'one'}, native, now=202) == ['inserted']
    passed('A file that changes between worker passes restarts stabilization and is hashed only after its final size and mtime agree')

    cat, _, work = fixture.setup()
    root = work / 'originals'
    retrying = root / '短暂占用.jpg'
    Image.new('RGB', (50, 50), 'green').save(retrying)
    observer = observer_for(root)
    observer.changed([(1, str(retrying))])
    registration.automatic(cat, observer, {'one'}, native, now=250)

    def offline(*_args):
        raise NativeUnavailable('generated bridge outage')

    assert registration.process(cat, {'one'}, offline, now=251) == ['retry']
    with cat.state() as db:
        row = dict(db.execute('SELECT * FROM discovery_candidates').fetchone())
    assert row['attempts'] == 1 and row['retry_after'] == 253
    assert registration.capture(cat, observer, {'one'}, now=252) == 0
    with cat.state() as db:
        retained = dict(db.execute('SELECT * FROM discovery_candidates').fetchone())
    assert retained['attempts'] == 1 and retained['retry_after'] == 253
    assert registration.process(Catalog(cat.config), {'one'},
                                lambda *_: {'state': 'existing'}, now=253) == ['existing']
    assert candidate_count(cat) == 0
    passed('Native unavailability retains the same receipt and backoff despite repeated hints; an idempotent existing result clears it after restart')

    cat, _, work = fixture.setup()
    root = work / 'originals'
    committed = root / '提交后退出.jpg'
    Image.new('RGB', (55, 44), 'purple').save(committed)
    observer = observer_for(root)
    observer.changed([(1, str(committed))])
    registration.automatic(cat, observer, {'one'}, native, now=300)
    manifest = work / 'registration-child.json'
    manifest.write_text(json.dumps(cat.config), encoding='utf-8')
    process = subprocess.run(
        [sys.executable, str(Path(__file__).resolve()), '--child', str(manifest)],
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0,
        capture_output=True,
    )
    assert process.returncode == 79 and candidate_count(cat) == 1
    with cat.db('one') as db:
        assert db.execute('SELECT count(*) FROM afiles WHERE name=?', (committed.name,)).fetchone()[0] == 1
    assert registration.process(Catalog(cat.config), {'one'},
                                lambda *_: {'state': 'existing'}, now=302) == ['existing']
    with cat.db('one') as db:
        assert db.execute('SELECT count(*) FROM afiles WHERE name=?', (committed.name,)).fetchone()[0] == 1
    passed('An actual child exit after a simulated native commit leaves one durable receipt and restart does not duplicate the catalog row')

    cat, _, work = fixture.setup()
    root = work / 'originals'
    observer = observer_for(root)
    paths = []
    for index in range(3):
        path = root / f'bounded-{index}.jpg'
        Image.new('RGB', (20, 20), (index * 40, 0, 0)).save(path)
        paths.append(path)
    observer.changed([(1, str(path)) for path in paths])
    old_limit = registration.MAX_CANDIDATES
    registration.MAX_CANDIDATES = 2
    try:
        assert registration.capture(cat, observer, {'one'}, now=400) == 2
    finally:
        registration.MAX_CANDIDATES = old_limit
    with cat.state() as db:
        assert db.execute('SELECT count(*) FROM discovery_candidates').fetchone()[0] == 2
        assert db.execute('SELECT overflow FROM discovery_candidate_state WHERE library=?', ('one',)).fetchone()[0] == 1
    passed('The persistent queue is bounded and records overflow instead of evicting an older unprocessed candidate')

    cat, _, work = fixture.setup()
    root = work / 'originals'
    observer = observer_for(root)
    deleted = root / 'gone.jpg'
    ignored = root / 'notes.txt'
    deleted.write_bytes(b'gone')
    ignored.write_text('not media', encoding='utf-8')
    observer.changed([(1, str(deleted)), (1, str(ignored))])
    registration.capture(cat, observer, {'one'}, now=500)
    deleted.unlink()
    assert set(registration.process(cat, {'one'}, native, now=500)) == {'gone', 'ignored'}
    assert candidate_count(cat) == 0
    passed('Deleted and unsupported hints are discarded without a catalog delete or native write')

    cat, _, work = fixture.setup()
    root = work / 'originals'
    if os.name == 'nt':
        with cat.db('one', True) as db:
            db.execute("UPDATE afolders SET path='\\\\?\\' || path")
        assert registration._registered_names(
            cat, 'one', root, {'fixture-0.jpg', 'missing.jpg'}) == {'fixture-0.jpg'}
        passed('Recovery recognizes catalog folder rows stored with a Windows extended-path prefix and does not requeue registered files')
    unreported = root / '溢出后恢复.jpg'
    Image.new('RGB', (72, 54), 'orange').save(unreported)
    observer = observer_for(root)
    observer._overflow('one')
    calls.clear()
    assert registration.automatic(cat, observer, {'one'}, native, now=600) == ['observed']
    assert candidate_count(cat) == 1 and not calls
    with cat.state() as db:
        state = dict(db.execute('SELECT * FROM discovery_candidate_state').fetchone())
    assert state['overflow'] == 0
    assert registration.process(Catalog(cat.config), {'one'}, native, now=601) == ['inserted']
    assert calls[0][1]['relative_path'] == unreported.name
    passed('A persisted watcher overflow performs a bounded directory recovery, skips registered originals and finds an unreported new file')

    cat, _, work = fixture.setup()
    root = work / 'originals'
    unavailable = root / '监听器启动前.jpg'
    Image.new('RGB', (68, 52), 'cyan').save(unavailable)
    observer = observer_for(root)
    observer.ready = False
    assert registration.automatic(cat, observer, {'one'}, native, now=700) == ['observed']
    assert registration.process(cat, {'one'}, native, now=701) == ['inserted']
    passed('An unhealthy watcher requests the same persistent bounded recovery without requiring an in-memory hint')

    # Drive the real page boundary and verify the exact pending set at each cursor.
    cat, _, work = fixture.setup()
    root = work / 'originals'
    hidden_directory = root / '.hidden'
    hidden_directory.mkdir()
    (hidden_directory / 'excluded.jpg').write_bytes(b'hidden generated fixture')
    expected_hashes = {}
    for index in range(260):
        name = f'recovery-{index:03d}.jpg'
        data = f'generated recovery fixture {index}'.encode()
        (root / name).write_bytes(data)
        expected_hashes[name] = hashlib.sha256(data).hexdigest()
    with cat.db('one') as db:
        original_rows = [tuple(row) for row in db.execute('SELECT * FROM afiles ORDER BY id')]
    observer = observer_for(root)
    hinted = str(root / 'recovery-000.jpg')
    observer.changed([(1, hinted), (1, hinted)])
    observer._overflow('one')
    assert registration.capture(cat, observer, {'one'}, now=800) == 1
    entries = sorted((entry.name for entry in root.iterdir()), key=os.path.normcase)
    for turn, boundary in enumerate((128, 256, len(entries))):
        resumed = cat if turn == 0 else Catalog(cat.config)
        complete = boundary == len(entries)
        result = registration.recover(resumed, {'one'}, now=800 + turn)
        expected_result = ['complete' if complete else 'partial']
        if turn == 0:
            expected_result.append('complete')  # The fixture also has an empty upload album.
        assert sorted(result) == sorted(expected_result), (turn, result)
        with resumed.state() as db:
            cursor = db.execute('''SELECT cursor_key,cursor_name FROM discovery_scan_dirs
                WHERE library=? AND path_key=?''', ('one', key(root))).fetchone()
            pending = list(db.execute('''SELECT album_id,relative_path FROM discovery_candidates
                WHERE library=?''', ('one',)))
            overflow = db.execute('''SELECT overflow FROM discovery_candidate_state
                WHERE library=?''', ('one',)).fetchone()[0]
        name = entries[boundary - 1]
        expected_cursor = None if complete else (os.path.normcase(name), name)
        assert (None if cursor is None else tuple(cursor)) == expected_cursor
        assert overflow == int(not complete)
        expected_page = {(1, name) for name in entries[:boundary] if name in expected_hashes}
        assert len(pending) == len(expected_page)
        assert {tuple(row) for row in pending} == expected_page

    native_calls = {}

    def recording_native(_config, action, payload):
        assert action == 'discovery_register'
        assert (payload['library'], payload['album_id']) == ('one', 1)
        name = payload['relative_path']
        assert name not in native_calls, name
        native_calls[name] = payload['sha256']
        return {'state': 'inserted', 'id': len(native_calls)}

    budget = registration.PROCESS_BUDGET
    worker_rounds = 2 * ((len(expected_hashes) + budget - 1) // budget)
    for turn in range(worker_rounds):
        results = registration.process(
            resumed, {'one'}, recording_native, now=900 + turn)
        assert len(results) <= budget
        assert set(results) <= {'observed', 'inserted'}
    assert candidate_count(resumed) == 0
    assert native_calls == expected_hashes
    with resumed.db('one') as db:
        assert [tuple(row) for row in db.execute('SELECT * FROM afiles ORDER BY id')] == original_rows
    passed('A 260-file overflow recovery resumes at both 128-entry page boundaries, drains within per-round limits, preserves original rows, and registers each new file once with the correct hash')

    cat, _, work = fixture.setup()
    root = work / 'originals'
    nested = root / 'nested'
    nested.mkdir()
    nested_photo = nested / 'nested-new.jpg'
    nested_photo.write_bytes(b'generated nested album fixture')
    with cat.db('one', True) as db:
        db.execute('''INSERT INTO albums(name,path,created_at,modified_at)
            VALUES (?,?,1,1)''', ('Nested originals', str(nested)))
        nested_album_id = db.execute('SELECT last_insert_rowid()').fetchone()[0]
    observer = observer_for(root)
    observer._overflow('one')
    registration.capture(cat, observer, {'one'}, now=1199)
    assert registration.recover(cat, {'one'}, now=1200) == ['complete'] * 3
    with cat.state() as db:
        assert not db.execute('SELECT 1 FROM discovery_scan_dirs LIMIT 1').fetchone()
        row = dict(db.execute('SELECT * FROM discovery_candidates').fetchone())
    assert row['album_id'] == nested_album_id
    assert row['relative_path'] == nested_photo.name
    observer.changed([(1, str(nested_photo)), (1, str(nested_photo))])
    assert registration.capture(cat, observer, {'one'}, now=1201) == 0
    assert registration.capture(cat, observer, {'one'}, now=1202) == 0
    assert candidate_count(cat) == 1
    nested_calls = []

    def nested_native(_config, action, payload):
        assert action == 'discovery_register'
        nested_calls.append(payload)
        return {'state': 'inserted', 'id': 99}

    assert registration.process(cat, {'one'}, nested_native, now=1203) == ['observed']
    assert registration.process(Catalog(cat.config), {'one'}, nested_native,
                                now=1204) == ['inserted']
    assert len(nested_calls) == 1
    assert (nested_calls[0]['library'], nested_calls[0]['album_id']) == ('one', nested_album_id)
    assert nested_calls[0]['relative_path'] == nested_photo.name
    assert candidate_count(cat) == 0
    with cat.db('one') as db:
        assert db.execute('SELECT count(*) FROM afiles WHERE name LIKE ?',
                          ('fixture-%',)).fetchone()[0] == 3
    passed('An overflow walk skips the nested root from its parent, assigns a nested photo only to the deepest album, and duplicate hints do not repeat registration')

    # A new overflow during a partial walk must remain pending after the old
    # cursor finishes, then force a fresh pass that sees entries before it.
    cat, _, work = fixture.setup()
    root = work / 'originals'
    late = root / '00-created-before-second-overflow.jpg'
    observer = observer_for(root)
    observer.ready = False
    original_budget = registration.RECOVERY_ENTRY_BUDGET
    registration.RECOVERY_ENTRY_BUDGET = 2
    try:
        observer._overflow('one')
        registration.capture(cat, observer, {'one'}, now=3000)
        first_page = registration.recover(cat, {'one'}, now=3000)
        with cat.state() as db:
            cursor = db.execute('''SELECT cursor_name FROM discovery_scan_dirs
                WHERE library=? AND path_key=?''', ('one', key(root))).fetchone()
            state = dict(db.execute('''SELECT * FROM discovery_candidate_state
                WHERE library=?''', ('one',)).fetchone())
        assert 'partial' in first_page and cursor and cursor['cursor_name']
        old_epoch = state['epoch']
        old_scan_epoch = state['scan_epoch']
        late.write_bytes(b'generated file before persisted cursor')
        observer._overflow('one')
        registration.capture(cat, observer, {'one'}, now=3001)
        with cat.state() as db:
            state = dict(db.execute('''SELECT * FROM discovery_candidate_state
                WHERE library=?''', ('one',)).fetchone())
        assert state['epoch'] == old_epoch + 1
        assert state['scan_epoch'] == old_scan_epoch and state['overflow'] == 1

        # Finish the original pass. Its stale scan_epoch must not acknowledge
        # the second loss or clear the durable overflow marker.
        registration.recover(Catalog(cat.config), {'one'}, now=3001)
        with cat.state() as db:
            state = dict(db.execute('''SELECT * FROM discovery_candidate_state
                WHERE library=?''', ('one',)).fetchone())
            assert not db.execute('''SELECT 1 FROM discovery_scan_dirs
                WHERE library=?''', ('one',)).fetchone()
        assert state['overflow'] == 1 and state['epoch'] != state['scan_epoch']

        # The next pass starts from the root, so the file before the old cursor is found.
        restarted = Catalog(cat.config)
        registration.recover(restarted, {'one'}, now=3002)
        with restarted.state() as db:
            row = dict(db.execute('''SELECT album_id,relative_path FROM discovery_candidates
                WHERE library=? AND path_key=?''', ('one', key(late))).fetchone())
            state = dict(db.execute('''SELECT * FROM discovery_candidate_state
                WHERE library=?''', ('one',)).fetchone())
        assert row == {'album_id': 1, 'relative_path': late.name}
        assert state['overflow'] == 1 and state['epoch'] == state['scan_epoch']

        observer.changed([(1, str(late)), (1, str(late))])
        assert registration.capture(restarted, observer, {'one'}, now=3003) == 0
        assert registration.capture(restarted, observer, {'one'}, now=3004) == 0
        assert candidate_count(restarted) == 1
        original_rows = None
        with cat.db('one') as db:
            original_rows = [tuple(row) for row in db.execute('SELECT * FROM afiles ORDER BY id')]
        committed = set()
        native_calls = []

        def idempotent_native(_config, action, payload):
            assert action == 'discovery_register'
            item = (payload['library'], payload['album_id'], payload['relative_path'])
            native_calls.append(item)
            if item in committed:
                return {'state': 'existing'}
            committed.add(item)
            return {'state': 'inserted', 'id': len(committed)}

        assert registration.process(restarted, {'one'}, idempotent_native,
                                    now=3005) == ['observed']
        assert registration.process(Catalog(cat.config), {'one'}, idempotent_native,
                                    now=3006) == ['inserted']
        assert committed == {('one', 1, late.name)} and len(native_calls) == 1
        for offset in range(8):
            current = Catalog(cat.config)
            with current.state() as db:
                state = dict(db.execute('''SELECT * FROM discovery_candidate_state
                    WHERE library=?''', ('one',)).fetchone())
            if not state['overflow']:
                break
            registration.recover(current, {'one'}, now=3007 + offset)
        else:
            raise AssertionError('recovery after the second overflow did not finish')
        with current.db('one') as db:
            assert [tuple(row) for row in db.execute('SELECT * FROM afiles ORDER BY id')] == original_rows
        assert candidate_count(current) == 0
        passed('A second overflow during a partial page is not cleared with the older epoch; fresh recovery finds the pre-cursor file without changing existing catalog rows or duplicating registration')
    finally:
        registration.RECOVERY_ENTRY_BUDGET = original_budget

    # A stable unhealthy watcher should trigger periodic recovery only after
    # the last completed walk; a new Catalog must resume the cursor.
    cat, _, work = fixture.setup()
    root = work / 'originals'
    late = root / 'zz-late-without-notification.jpg'
    observer = observer_for(root)
    observer.ready = False
    original_budget = registration.RECOVERY_ENTRY_BUDGET
    original_interval = registration.RECOVERY_INTERVAL
    assert registration.RECOVERY_INTERVAL == 300
    registration.RECOVERY_ENTRY_BUDGET = 2
    registration.RECOVERY_INTERVAL = 5
    try:
        start = 2000
        for offset in range(8):
            current = cat if offset == 0 else Catalog(cat.config)
            registration.automatic(current, observer, {'one'}, native,
                                   now=start + offset)
            with current.state() as db:
                state = dict(db.execute('''SELECT * FROM discovery_candidate_state
                    WHERE library=?''', ('one',)).fetchone())
            if not state['overflow']:
                break
        else:
            raise AssertionError('initial unhealthy-watcher recovery did not finish')
        with current.state() as db:
            assert not db.execute('''SELECT 1 FROM discovery_scan_dirs
                WHERE library=?''', ('one',)).fetchone()
        completion_time = state['updated']
        late.write_bytes(b'generated file without a watcher notification')

        for offset in (1, 2, registration.RECOVERY_INTERVAL - 1):
            current = Catalog(cat.config)
            registration.automatic(current, observer, {'one'}, native,
                                   now=completion_time + offset)
            with current.state() as db:
                state = dict(db.execute('''SELECT * FROM discovery_candidate_state
                    WHERE library=?''', ('one',)).fetchone())
                assert not db.execute('''SELECT 1 FROM discovery_scan_dirs
                    WHERE library=?''', ('one',)).fetchone()
            assert not state['overflow']
            assert candidate_count(current) == 0

        due = completion_time + registration.RECOVERY_INTERVAL
        current = Catalog(cat.config)
        registration.automatic(current, observer, {'one'}, native, now=due)
        with current.state() as db:
            state = dict(db.execute('''SELECT * FROM discovery_candidate_state
                WHERE library=?''', ('one',)).fetchone())
            cursor = db.execute('''SELECT cursor_name FROM discovery_scan_dirs
                WHERE library=? AND path_key=?''', ('one', key(root))).fetchone()
        assert state['overflow'] == 1 and cursor and cursor['cursor_name']
        assert candidate_count(current) == 0

        current = Catalog(cat.config)
        assert registration.automatic(current, observer, {'one'}, native,
                                      now=due + 1) == ['observed']
        assert candidate_count(current) == 1
        with current.state() as db:
            state = dict(db.execute('''SELECT * FROM discovery_candidate_state
                WHERE library=?''', ('one',)).fetchone())
            assert not db.execute('''SELECT 1 FROM discovery_scan_dirs
                WHERE library=?''', ('one',)).fetchone()
        assert state['overflow'] == 0
        assert registration.automatic(Catalog(cat.config), observer, {'one'},
                                      native, now=due + 2) == ['inserted']
        assert candidate_count(current) == 0

        passed('An unavailable watcher is rescanned only at the controlled interval; a fresh Catalog resumes the persisted page and registers the missed file')
    finally:
        registration.RECOVERY_ENTRY_BUDGET = original_budget
        registration.RECOVERY_INTERVAL = original_interval

    def scan_state(cat, root):
        with cat.state() as db:
            state = db.execute("""SELECT epoch,scan_epoch,overflow
                FROM discovery_candidate_state WHERE library='one'""").fetchone()
            cursor = db.execute("""SELECT cursor_key,cursor_name FROM discovery_scan_dirs
                WHERE library='one' AND path_key=?""", (key(root),)).fetchone()
        return tuple(state), tuple(cursor) if cursor is not None else None

    def finish_outage(page_budget):
        cat, _, work = fixture.setup()
        root = work / 'originals'
        late = root / '00-no-hint.jpg'
        observer = observer_for(root)
        observer.ready = False
        observer._overflow('one')
        calls = []

        def record_native(_config, action, payload):
            assert action == 'discovery_register'
            calls.append((payload['album_id'], payload['relative_path']))
            return {'state': 'inserted', 'id': 99}

        with patch.object(registration, 'RECOVERY_ENTRY_BUDGET', page_budget):
            assert registration.automatic(cat, observer, {'one'}, record_native, now=4000) == []
            initial, cursor = scan_state(cat, root)
            in_progress = page_budget == 2
            assert initial == (1, 1, int(in_progress))
            assert (cursor is not None) == in_progress

            late.write_bytes(b'generated while the watcher is down')
            # The semantic consumer can already have acknowledged the old loss.
            rows, overflow, _ = observer.snapshot('one')
            observer.ack('one', rows, overflow)
            resumed = Catalog(cat.config)
            registration.capture(resumed, observer, {'one'}, now=4001)
            assert scan_state(resumed, root) == (initial, cursor), (
                'acknowledging the old overflow must not queue another scan during the same outage'
            )
            observer.ready = True
            registration.capture(resumed, observer, {'one'}, now=4001)
            assert scan_state(resumed, root) == ((2, 1, 1), cursor), (
                'watcher recovery must queue one catch-up without rewinding the cursor'
            )

            if in_progress:
                assert registration.recover(resumed, {'one'}, now=4001) == ['complete']
                assert scan_state(resumed, root) == ((2, 1, 1), None)
                assert candidate_count(resumed) == 0

            assert registration.automatic(resumed, observer, {'one'}, record_native,
                                          now=4002) == ['observed']
            assert registration.automatic(Catalog(cat.config), observer, {'one'}, record_native,
                                          now=4003) == ['inserted']
            assert calls == [(1, late.name)]
            assert candidate_count(resumed) == 0
            assert scan_state(resumed, root) == ((2, 2, 0), None)
            for now in (4004, 4400, 4800):
                assert registration.automatic(Catalog(cat.config), observer, {'one'},
                                              record_native, now=now) == []
                assert scan_state(resumed, root) == ((2, 2, 0), None)

            observer.ready = False
            registration.capture(Catalog(cat.config), observer, {'one'}, now=4801)
            assert scan_state(resumed, root) == ((3, 2, 1), None), (
                'a separate outage must start recovery without requiring an explicit overflow'
            )

    finish_outage(128)
    passed('Watcher recovery after a completed outage scan catches unannounced files before the next interval and stops periodic scans')
    finish_outage(2)
    passed('Watcher recovery preserves an in-flight cursor and schedules one fresh pass for files created before that cursor')

    report = {
        'passed': True,
        'checks': checks,
        'actualChildExitCode': 79,
        'actualChildExitCount': 1,
        'actualSQLite': True,
        'actualGeneratedFiles': True,
        'nativeRegistrationStubbed': True,
        'actualWatchfiles': False,
        'personalWrites': False,
        'scope': __doc__,
    }
    (WORK / 'discovery-registration-report.json').write_text(
        json.dumps(report, indent=2, ensure_ascii=False), encoding='utf-8')
    print('COMPLETE', len(checks), 'durable discovery registration checks', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--child', type=Path)
    args = parser.parse_args()
    child(args.child) if args.child else main()
