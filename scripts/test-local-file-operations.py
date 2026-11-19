"""Generated-only real local worker, catalog, IO and process-exit recovery.

No personal catalog or HTTP service is used. Companion bytes exercise grouping,
not video decoding. Explicit checkpoint exits are real child process exits;
late file collisions and SQL failures are separately described injections.
"""
from pathlib import Path
import hashlib
import importlib.util
import json
import os
import sqlite3
import subprocess
import sys
import uuid
import argparse
from fusion_test_paths import distinct_volume_root

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--cross-volume-work', type=Path, help='Explicit external test root for a real second-volume check; omitted in isolated runs')
args, _unknown = parser.parse_known_args()
WORK = ROOT / 'work/integration-phase21/local-files'
sys.path.insert(0, str(ROOT / 'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_local_files import ORIGIN, enqueue, perform, recover
from fusion_file_execution import marker_path
from fusion_file_plan import FileOperationError


if len(sys.argv) > 1 and sys.argv[1] == '--child':
    data = json.loads(Path(sys.argv[2]).read_text(encoding='utf-8'))
    def checkpoint(name):
        if name == sys.argv[3]:
            os._exit(77)
    perform(Catalog(data['config']), data['request'], checkpoint)
    sys.exit(0)


WORK.mkdir(parents=True, exist_ok=True)
module = importlib.util.spec_from_file_location('fixture', ROOT / 'scripts/test-desktop-host.py')
fixture = importlib.util.module_from_spec(module)
module.loader.exec_module(fixture)
checks, crashes = [], []


def digest(path):
    with Path(path).open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def setup(action='rename', cross=False, replace=False):
    home = WORK / uuid.uuid4().hex
    home.mkdir()
    source, upload = home / 'originals', home / 'upload'
    source.mkdir()
    upload.mkdir()
    database = home / 'catalog.db'
    fixture.database(database, source, upload)
    config = dict(enabled=False, statePath=str(home / 'host.db'), currentLibrary='one', cachePath=str(home / 'cache'),
                  libraries=[dict(id='one', database=str(database), uploadPath=str(upload))])
    cat = Catalog(config)
    movie = source / 'fixture-0.MOV'
    movie.write_bytes(b'generated MOV companion grouping bytes')
    (source / 'fixture-0.AAE').write_bytes(b'generated AAE metadata')
    (source / 'fixture-0.JPG.XMP').write_bytes(b'generated XMP metadata')
    with cat.db('one', True) as c:
        c.execute('INSERT INTO afiles(id,folder_id,name,size,file_type,created_at,modified_at,width,height) VALUES(50,1,?,?,2,1,1,320,240)',
                  (movie.name, movie.stat().st_size))
        c.execute("UPDATE afiles SET live_photo_video_id=50,media_subtype='live_photo',embeds=? WHERE id=1", (b'vector kept exactly',))
    target = source / 'Target'
    target.mkdir()
    album = 1
    if cross:
        if args.cross_volume_work is None:
            raise AssertionError('cross-volume fixture requires --cross-volume-work; isolated runs skip it')
        target = distinct_volume_root(args.cross_volume_work, source) / home.name
        target.mkdir(parents=True)
        assert target.stat().st_dev != source.stat().st_dev
        with (source / 'fixture-0.jpg').open('ab') as f:
            f.write(os.urandom(3 * 1024 * 1024))
        with cat.db('one', True) as c:
            st = (source / 'fixture-0.jpg').stat()
            c.execute('UPDATE afiles SET size=?,modified_at=? WHERE id=1', (st.st_size, int(st.st_mtime)))
            c.execute("INSERT INTO albums(id,name,path,file_types,excluded_folders) VALUES(3,'Cross volume',?,7,'[]')", (str(target),))
        album = 3
    with cat.db('one', True) as c:
        c.execute('INSERT INTO afolders(id,album_id,name,path) VALUES(3,?,?,?)', (album, target.name, str(target)))
    spec = dict(origin=ORIGIN, library='one', file_id=1, file_path=str(source / 'fixture-0.jpg'),
                action=action, operation_id=str(uuid.uuid4()))
    if action == 'rename':
        spec['name'] = 'Renamed.jpg'
    elif action == 'move':
        spec.update(target_folder_id=3, target_path=str(target), policy='replace' if replace else 'keep_both')
    elif action == 'move_out':
        target = (distinct_volume_root(args.cross_volume_work, source) / 'outside' / home.name) if cross else home / 'outside'
        target.mkdir(parents=True)
        spec.update(target_path=str(target), policy='keep_both')
    originals = {p.name: digest(p) for p in source.iterdir() if p.is_file() and p.name.casefold().startswith('fixture-0.')}
    old_target = None
    if replace:
        dest = target / 'fixture-0.jpg'
        dest.write_bytes(b'old destination original kept until commit')
        old_target = digest(dest)
        with cat.db('one', True) as c:
            c.execute('INSERT INTO afiles(id,folder_id,name,size,file_type,created_at,modified_at,width,height) VALUES(60,3,?,?,1,1,1,20,20)',
                      (dest.name, dest.stat().st_size))
    data = dict(config=config, request=spec)
    manifest = home / 'input.json'
    manifest.write_text(json.dumps(data), encoding='utf-8')
    return dict(home=home, source=source, target=target, originals=originals, data=data, manifest=manifest,
                cat=cat, spec=spec, old_target=old_target)


def verify(value):
    cat, spec = value['cat'], value['spec']
    with cat.db('one') as c:
        source = c.execute('SELECT name,folder_id,embeds FROM afiles WHERE id=1').fetchone()
        companion = c.execute('SELECT name,folder_id FROM afiles WHERE id=50').fetchone()
        rows = [dict(r) for r in c.execute('SELECT phase,result FROM fusion_file_operations WHERE user_id=0')]
        assert len(rows) == 1 and rows[0]['phase'] == 'done', rows
        if spec['action'] in ('delete', 'move_out'):
            assert source is None and companion is None
        else:
            assert source['embeds'] == b'vector kept exactly' and companion is not None
    assert not marker_path(cat, 'one').exists()
    if spec['action'] == 'delete':
        for name in value['originals']:
            assert not (value['source'] / name).exists()
        return
    dest = value['source'] if spec['action'] == 'rename' else value['target']
    for name, expected in value['originals'].items():
        renamed = name.replace('fixture-0', Path(spec['name']).stem, 1) if spec['action'] == 'rename' else name
        assert digest(dest / renamed) == expected, renamed
        if dest != value['source']:
            assert not (value['source'] / name).exists()
    assert not any(p.name.startswith('.photofusion-') for p in value['source'].iterdir())


def native_fixture():
    value = setup()
    fixture_path = ROOT / 'work/integration-phase21/native-runner-input.json'
    fixture_path.write_text(json.dumps(value['data']), encoding='utf-8')
    (ROOT / 'work/integration-phase21/native-runner-expected.json').write_text(json.dumps(dict(originals=value['originals'],
        source=str(value['source']), database=value['data']['config']['libraries'][0]['database'], fileId=1,
        expectedName='Renamed.jpg', sourceVectorHex=b'vector kept exactly'.hex()), indent=2), encoding='utf-8')


if '--native-fixture' in sys.argv:
    native_fixture()
    print('Prepared fresh generated-only fixture for compiled native runner')
    sys.exit(0)


for action in ('rename', 'move', 'move_out', 'delete'):
    value = setup(action)
    command = [str(ROOT / 'src-tauri/resources/mobile/python/python.exe'), '-B', str(ROOT / 'deployment/librephotos/fusion_local_files.py')]
    result = subprocess.run(command, input=json.dumps(value['data']).encode(), capture_output=True, check=True)
    reply = json.loads(result.stdout)
    assert reply['ok'], reply
    verify(value)
    replay = perform(value['cat'], value['spec'])
    assert replay['task']['state'] == 'done'
    checks.append(action + ': actual bundled Python, disabled HTTP config, exact four resource bytes and replay')

if args.cross_volume_work:
    for cross, replace in ((True, False), (False, True), (True, True)):
        value = setup('move', cross=cross, replace=replace)
        perform(value['cat'], value['spec'])
        verify(value)
        checks.append(f'move crossVolume={cross} replace={replace}: exact grouped bytes and preserved source metadata')
else:
    value = setup('move', cross=False, replace=True)
    perform(value['cat'], value['spec'])
    verify(value)
    checks.append('move crossVolume=False replace=True: exact grouped bytes and preserved source metadata')
    print('SKIP distinct-volume local file moves: no --cross-volume-work supplied; no external volume was accessed', flush=True)

value = setup()
value['spec']['name'] = 'FIXTURE-0.jpg'
perform(value['cat'], value['spec'])
verify(value)
assert 'FIXTURE-0.jpg' in [p.name for p in value['source'].iterdir()]
checks.append('Windows case-only native group rename preserves requested spelling')

native_config = os.environ.get('FUSION_LOCAL_SORT_CONFIG')
if native_config:
    config = json.loads(Path(native_config).read_text(encoding='utf-8'))
    value = setup()
    value['cat'].config['nativeBridge'] = config['nativeBridge']
    value['spec']['name'] = '整理照片2.jpg'
    result = subprocess.run([str(ROOT / 'src-tauri/resources/mobile/python/python.exe'), '-B',
                            str(ROOT / 'src-tauri/resources/librephotos/fusion_local_files.py')],
                           input=json.dumps(dict(config=value['cat'].config, request=value['spec'])).encode(),
                           capture_output=True, check=True)
    assert json.loads(result.stdout)['ok'], result.stdout[-500:]
    verify(value)
    from fusion_native import call
    expected = call(value['cat'].config, 'file_name_keys', dict(names=['整理照片2.jpg']))['keys'][0]
    with value['cat'].db('one') as c:
        assert c.execute('SELECT name_pinyin FROM afiles WHERE id=1').fetchone()[0] == expected
    checks.append('CJK names use actual desktop native pinyin keys via read-only private bridge, no model or personal catalog writes')

value = setup('move', replace=True)
(value['target'] / 'fixture-0.MOV').write_bytes(b'old paired target movie')
(value['target'] / 'fixture-0.AAE').write_bytes(b'old paired target edits')
with value['cat'].db('one', True) as c:
    c.execute("INSERT INTO afiles(id,folder_id,name,size,file_type,created_at,modified_at,width,height) VALUES(61,3,'fixture-0.MOV',22,2,1,1,20,20)")
    c.execute("UPDATE afiles SET live_photo_video_id=61,media_subtype='live_photo' WHERE id=60")
perform(value['cat'], value['spec'])
verify(value)
with value['cat'].db('one') as c:
    assert c.execute('SELECT COUNT(*) FROM afiles WHERE id IN (60,61)').fetchone()[0] == 0
checks.append('replace a complete existing Live Photo group without mixing its old sidecars')

crash_cases = [
    ('rename', False, False, ['prepared', 'marked', 'moving', 'parked:3', 'moved:3', 'committed', 'done_recorded']),
    ('move', False, True, ['parked:4', 'moved:3', 'committed']),
    ('move_out', False, False, ['moving', 'moved:0', 'committed']),
    ('delete', False, False, ['parked:3', 'committed']),
]
if args.cross_volume_work:
    crash_cases.insert(1, ('move', True, False, ['copy_created:0', 'copied:0', 'moving', 'moved:0', 'committed']))
    crash_cases.append(('move_out', True, False, ['copied:0', 'moved:0', 'committed']))
else:
    print('SKIP distinct-volume child-exit recovery: no --cross-volume-work supplied; no external volume was accessed', flush=True)
for action, cross, replace, stops in crash_cases:
    for stop in stops:
        value = setup(action, cross=cross, replace=replace)
        child = subprocess.run([sys.executable, __file__, '--child', str(value['manifest']), stop], capture_output=True)
        assert child.returncode == 77, (action, stop, child.returncode, child.stderr[-900:])
        recover(Catalog(value['data']['config']))
        verify(value)
        crashes.append(dict(action=action, crossVolume=cross, replace=replace, actualProcessExitAt=stop, passed=True))

value = setup()
late = value['source'] / 'Renamed.jpg'
def collision(stage):
    if stage == 'prepared':
        late.write_bytes(b'new unrelated external file')
try:
    perform(value['cat'], value['spec'], collision)
    raise AssertionError('late target must be rejected')
except FileOperationError:
    pass
assert late.read_bytes() == b'new unrelated external file'
for name, expected in value['originals'].items():
    assert digest(value['source'] / name) == expected
checks.append('injected late destination collision: unrelated file preserved and originals restored')

value = setup('move', replace=True)
def sql_failure(stage):
    if stage == 'moving':
        with value['cat'].db('one', True) as c:
            c.execute("CREATE TRIGGER qa_fail BEFORE UPDATE OF folder_id ON afiles BEGIN SELECT RAISE(ABORT,'controlled SQL failure'); END")
try:
    perform(value['cat'], value['spec'], sql_failure)
    raise AssertionError('SQL failure must be reported')
except FileOperationError:
    pass
for name, expected in value['originals'].items():
    assert digest(value['source'] / name) == expected
assert digest(value['target'] / 'fixture-0.jpg') == value['old_target']
checks.append('injected catalog commit failure: incoming group and replaced destination both restored')

value = setup('move')
value['spec']['target_path'] = str(value['source'])
try:
    perform(value['cat'], value['spec'])
    raise AssertionError('mismatched folder ID/path must be rejected')
except FileOperationError:
    pass
checks.append('stale/mismatched destination ID rejected before IO')

value = setup()
value['spec']['action'] = 'delete'
lib, row = enqueue(value['cat'], value['spec'])
with value['cat'].state() as c:
    c.execute('DELETE FROM operation_routes')
assert recover(value['cat']) == ['cancelled']
assert (value['source'] / 'fixture-0.jpg').is_file()
checks.append('unregistered imported native job cannot execute against disk')

from fusion_file_operations import _request
value = setup()
try:
    _request(dict(operation_id='public-operation-' + uuid.uuid4().hex, photo_id=str(uuid.uuid4()),
                  operation='delete', base={}, permanent=True, native=value['spec']))
    raise AssertionError('public parser must reject private native plans')
except FileOperationError as error:
    assert error.code == 'invalid_request'
checks.append('public API parser rejects private native owner plans')

value = setup('move')
enqueue(value['cat'], value['spec'])
value['cat'].config['currentLibrary'] = 'other'
recover(value['cat'])
verify(value)
checks.append('registered native operation recovers its original library after desktop selection changes')

from fusion_file_coord import exclusive
value = setup()
with exclusive(value['data']['config']['libraries'][0]['database']):
    try:
        perform(value['cat'], value['spec'])
        raise AssertionError('busy scan lock must defer original IO')
    except FileOperationError as error:
        assert error.code == 'native_file_pending'
    assert (value['source'] / 'fixture-0.jpg').is_file()
recover(value['cat'])
verify(value)
checks.append('busy scan lock preserves queued native request and resumes it after releasing the lock')

# Generated input for the compiled Rust runner's exact production spawn function.
native_fixture()
report = dict(passed=True, checks=checks, processExitRecovery=crashes, actualBundledPython=True,
              actualHttpServerRequired=False, generatedOnly=True, physicalDevice=False,
              separateActualVolumes=bool(args.cross_volume_work),
              skipped=[] if args.cross_volume_work else ['distinct-volume local file moves', 'distinct-volume child-exit recovery'],
              scope='Real local one-shot Python/SQLite/files and actual child exits; distinct volumes require explicit provision, collision and SQL failures are injected, not real power loss')
(ROOT / 'work/integration-phase21/local-file-report.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
print(json.dumps(dict(passed=True, checks=len(checks), actualChildExitCases=len(crashes)), indent=2))
