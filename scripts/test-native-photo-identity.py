"""Native scan and discovery entry points over generated photo identities."""
import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import socket
import sqlite3
import struct
import subprocess
import tempfile
import time

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SERVICE = 't_cloud::semantic_fixture::shared_semantic_real_native_fixture_service'


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main(binary):
    parent = ROOT / 'work/integration-phase35'
    parent.mkdir(parents=True, exist_ok=True)
    extended = '\\\\?\\' + str(parent.resolve())
    with tempfile.TemporaryDirectory(prefix='identity-', dir=extended) as temporary:
        home = parent / Path(temporary).name
        upload = home / 'native/one/upload'
        upload.mkdir(parents=True)
        names = ('rename', 'edited', 'alias', 'move')
        for name in names:
            Image.new('RGB', (64, 48), 'red').save(upload / (name + '.bmp'))
        native = home / 'native'
        spec = home / 'spec.json'
        spec.write_text(json.dumps({'work': str(native.resolve()),
                                    'resources': str(ROOT / 'src-tauri/resources/models')}))
        env = dict(os.environ, FUSION_SEMANTIC_FIXTURE=str(spec.resolve()))
        env['PATH'] = str(ROOT / 'src-tauri/resources/librephotos/onnxruntime/capi') + os.pathsep + str(binary.parent.parent) + os.pathsep + env['PATH']
        with (home / 'native.log').open('wb') as log:
            process = subprocess.Popen([str(binary), SERVICE, '--exact', '--ignored',
                                        '--nocapture', '--test-threads=1'],
                                       cwd=ROOT / 'src-tauri', env=env, stdout=log,
                                       stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)
            try:
                deadline = time.monotonic() + 150
                ready = native / 'native-ready-private.json'
                while not ready.exists():
                    if process.poll() is not None or time.monotonic() >= deadline:
                        raise AssertionError((home / 'native.log').read_text(errors='replace')[-2000:])
                    time.sleep(0.2)
                cfg = json.loads(ready.read_text(encoding='utf-8-sig'))
                database = next(lib['database'] for lib in cfg['libraries'] if lib['id'] == 'one').removeprefix('\\\\?\\')

                @contextmanager
                def db():
                    connection = sqlite3.connect(database)
                    try:
                        with connection:
                            yield connection
                    finally:
                        connection.close()

                def call(action, payload):
                    request = json.dumps({'token': cfg['nativeBridge']['token'],
                                          'action': action, 'payload': payload}).encode()
                    with socket.create_connection(('127.0.0.1', cfg['nativeBridge']['port']), timeout=30) as connection:
                        connection.sendall(struct.pack('>I', len(request)) + request)

                        def read(length):
                            result = b''
                            while len(result) < length:
                                chunk = connection.recv(length - len(result))
                                assert chunk, 'Native service closed its reply'
                                result += chunk
                            return result

                        return json.loads(read(struct.unpack('>I', read(4))[0]))

                def register(path):
                    return call('discovery_register', {'library': 'one', 'album_id': album,
                                'relative_path': str(path.relative_to(upload)), 'sha256': sha(path)})

                def row(file_id):
                    with db() as connection:
                        return connection.execute('SELECT a.name,a.is_favorite,a.embeds,i.sha256,f.path FROM afiles a '
                            'JOIN afolders f ON f.id=a.folder_id JOIN fusion_file_identity i ON i.file_id=a.id WHERE a.id=?',
                            (file_id,)).fetchone()

                with db() as connection:
                    ids = dict(connection.execute('SELECT name,id FROM afiles'))
                    album = connection.execute('SELECT album_id FROM afolders LIMIT 1').fetchone()[0]
                    connection.execute('UPDATE afiles SET is_favorite=1,embeds=?', (b'saved-native-vector',))
                initial_count = len(ids)
                before = upload / 'rename.bmp'
                after = upload / 'renamed.bmp'
                before.rename(after)
                assert call('semantic_fixture_scan', {'library': 'one'})['ok']
                with db() as connection:
                    assert connection.execute('SELECT count(*) FROM afiles').fetchone()[0] == initial_count, \
                        'Normal folder scan duplicated the renamed photo'
                assert row(ids['rename.bmp'])[:3] == ('renamed.bmp', 1, b'saved-native-vector')
                print('PASS normal scan preserves photo identity, favorite and vector after rename', flush=True)

                source = upload / 'alias.bmp'
                alias = upload / 'alias-link.bmp'
                os.link(source, alias)
                assert call('semantic_fixture_scan', {'library': 'one'})['ok']
                with db() as connection:
                    assert connection.execute('SELECT count(*) FROM afiles').fetchone()[0] == initial_count
                source.unlink()
                assert register(alias)['ok']
                assert row(ids['alias.bmp'])[:3] == ('alias-link.bmp', 1, b'saved-native-vector')
                print('PASS normal scan deduplicates hard links and the surviving link keeps the original record', flush=True)

                moved = upload / 'sub/moved.bmp'
                moved.parent.mkdir()
                (upload / 'move.bmp').rename(moved)
                assert register(moved)['ok']
                assert row(ids['move.bmp'])[:3] == ('moved.bmp', 1, b'saved-native-vector')
                print('PASS cross-folder discovery preserves the original photo record', flush=True)

                edited = upload / 'edited.bmp'
                original = row(ids['edited.bmp'])
                stamp = edited.stat()
                Image.new('RGB', (64, 48), 'blue').save(edited)
                os.utime(edited, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
                assert register(edited)['ok']
                assert row(ids['edited.bmp']) == original, 'Existing-path hint overwrote the original digest'
                renamed_edit = upload / 'edited-renamed.bmp'
                edited.rename(renamed_edit)
                assert not register(renamed_edit)['ok'], 'Changed bytes were accepted as a pure rename'
                assert row(ids['edited.bmp']) == original
                print('PASS edited bytes cannot replace the saved digest and bypass rename validation', flush=True)

                renamed_edit.rename(edited)
                assert call('semantic_fixture_scan', {'library': 'one'})['ok']
                refreshed = row(ids['edited.bmp'])
                assert refreshed[0] == 'edited.bmp' and refreshed[1] == 1
                assert refreshed[2] is None and refreshed[3] == sha(edited)
                print('PASS normal content refresh invalidates an old vector even with unchanged size and mtime', flush=True)

                preserved = row(ids['rename.bmp'])
                replacement = upload / 'temporary.bmp'
                Image.new('RGB', (64, 48), 'green').save(replacement)
                os.replace(replacement, after)
                assert call('semantic_fixture_scan', {'library': 'one'})['ok']
                assert row(ids['rename.bmp']) == preserved
                print('PASS a different object occupying an existing path cannot acquire the prior photo identity', flush=True)
            finally:
                (native / 'native.stop').touch()
                try:
                    process.wait(timeout=20)
                except subprocess.TimeoutExpired:
                    process.terminate()
                    process.wait(timeout=10)
    print('COMPLETE 6 native photo identity entry-point checks', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--binary', required=True, type=Path)
    args = parser.parse_args()
    main(args.binary.resolve())
