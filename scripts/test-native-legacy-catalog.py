"""Migrate the retained, generated 0.58 QA catalog with the real native core.

Copies SQLite files only; never opens the source database or copies accounts.
The pinned media fixture runs production create_db, adds an empty album/folder,
and avoids loading model weights. This is not a full desktop/profile migration.
"""
from pathlib import Path
import argparse
import collections
import hashlib
import json
import os
import shutil
import socket
import sqlite3
import struct
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
PROFILE = 'local.photofusion.qa.release058.debug'
NATIVE_TREE = '59c139a5e55f304866e3d98ff904ec6bc10c9ae3'
# Same binary reported version 0.66.0 through its semantic fixture status action.
BINARY_SHA256 = '1bdba08d75a3b0965f1b0da817cf43e494910bb0a6fcd777046d74e064a8b20a'
REVISION_TABLES = {
    'fusion_catalog_revision': ['id', 'value'],
    'fusion_discovery_policy': ['id', 'generation', 'value'],
    'fusion_scene_revision': ['id', 'generation', 'value'],
}


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def write(path, value):
    path.write_text(json.dumps(value, indent=2) + '\n', encoding='utf-8', newline='\n')


def plain(path):
    """Reject junctions/symlinks before resolving any supplied or source path."""
    path = Path(str(path).removeprefix('\\\\?\\')).absolute()
    for ancestor in (path, *path.parents):
        if ancestor.exists():
            require(not ancestor.is_symlink() and not ancestor.is_junction(),
                    'Linked paths are protected')
    return path.resolve()


def quote(name):
    return '"' + name.replace('"', '""') + '"'


def snapshot(path):
    result = {}
    with sqlite3.connect(path.as_uri() + '?mode=ro', uri=True) as db:
        require(db.execute('pragma integrity_check').fetchall() == [('ok',)],
                'SQLite integrity check failed')
        require(not db.execute('pragma foreign_key_check').fetchall(),
                'SQLite foreign key check failed')
        for _, name, kind, *_ in db.execute('pragma table_list').fetchall():
            if kind != 'table' or name.startswith('sqlite_'):
                continue
            columns = [row[1] for row in db.execute('pragma table_info(' + quote(name) + ')')]
            rows = db.execute('select ' + ','.join(map(quote, columns)) + ' from ' + quote(name))
            result[name] = (columns, list(rows))
    return result


def encoded(rows):
    def cell(value):
        if isinstance(value, bytes):
            return {'bytes': len(value), 'sha256': hashlib.sha256(value).hexdigest()}
        return value
    return collections.Counter(json.dumps([cell(v) for v in row], separators=(',', ':'))
                               for row in rows)


def compare(before, after, revision_deltas, allow_added_rows):
    checks = {}
    for table, (columns, rows) in before.items():
        require(table in after, 'Original table missing: ' + table)
        target_columns, target_rows = after[table]
        require(set(columns) <= set(target_columns), 'Original columns missing: ' + table)
        indices = [target_columns.index(column) for column in columns]
        projected = [tuple(row[i] for i in indices) for row in target_rows]
        check = {'sourceRows': len(rows), 'currentRows': len(projected),
                 'sourceColumnsRetained': True}
        if table in REVISION_TABLES:
            require(columns == REVISION_TABLES[table], 'Unexpected revision schema: ' + table)
            index = columns.index('value')
            old = {row[:index] + row[index + 1:]: row[index] for row in rows}
            new = {row[:index] + row[index + 1:]: row[index] for row in projected}
            require(len(old) == len(rows) == len(new) == len(projected),
                    'Duplicate or missing revision identity: ' + table)
            require(old.keys() == new.keys(), 'Revision identity/generation changed: ' + table)
            delta = revision_deltas[table]
            require(all(type(value) is int and type(new[key]) is int and new[key] == value + delta
                        for key, value in old.items()), 'Unexpected revision delta: ' + table)
            check.update(identityAndGenerationPreserved=True, expectedDelta=delta,
                         beforeValues=list(old.values()), afterValues=list(new.values()))
        else:
            missing = encoded(rows) - encoded(projected)
            require(not missing, 'Original row content changed: ' + table)
            # The album INSERT trigger also creates its persistent incarnation.
            added = {'albums': 1, 'afolders': 1, 'fusion_album_incarnations': 1}.get(
                table, 0) if allow_added_rows else 0
            require(len(projected) == len(rows) + added,
                    'Unexpected added or missing rows: ' + table)
            if not allow_added_rows:
                require(columns == target_columns and encoded(rows) == encoded(projected),
                        'Catalog changed on second startup: ' + table)
            check['originalRowsMissing'] = 0
        checks[table] = check
    if not allow_added_rows:
        require(before.keys() == after.keys(), 'Table set changed on second startup')
    return checks


def bridge_probe(bridge):
    require(bridge.get('protocol') == 1 and type(bridge.get('port')) is int,
            'Unexpected native bridge protocol')
    request = json.dumps({'action': 'file_name_keys', 'token': bridge['token'],
                          'payload': {'names': ['Photo10.JPG', 'photo2.jpg']}}).encode()
    with socket.create_connection(('127.0.0.1', bridge['port']), timeout=10) as stream:
        stream.settimeout(15)
        stream.sendall(struct.pack('!I', len(request)) + request)

        def exact(length):
            result = b''
            while len(result) < length:
                chunk = stream.recv(length - len(result))
                require(bool(chunk), 'Native bridge closed early')
                result += chunk
            return result

        length = struct.unpack('!I', exact(4))[0]
        require(0 < length < 262144, 'Unexpected native bridge response size')
        reply = json.loads(exact(length))
        keys = reply.get('value', {}).get('keys', [])
        require(reply.get('ok') and len(keys) == 2 and keys[0] != keys[1],
                'Native bridge probe failed')


def run_native(binary, work, number):
    spec = work / 'native-input.json'
    write(spec, {'work': str(work)})
    ready = work / 'native-ready-private.json'
    stop = work / 'native.stop'
    require(not ready.exists() and not stop.exists(), 'Stale fixture control files')
    env = {key: value for key, value in os.environ.items()
           if key.upper() in {'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT',
                              'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS'}}
    env['PATH'] = str(binary.parent.parent) + os.pathsep + str(Path(env['SYSTEMROOT']) / 'System32')
    env['FUSION_MEDIA_FIXTURE'] = str(spec)
    with (work / f'native-{number}.log').open('xb') as log:
        process = subprocess.Popen(
            [str(binary), 't_cloud::media_fixture::shared_media_native_fixture_service',
             '--exact', '--ignored', '--nocapture', '--test-threads=1'],
            cwd=ROOT / 'src-tauri', env=env, stdin=subprocess.DEVNULL,
            stdout=log, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)
        try:
            deadline = time.monotonic() + 90
            while not ready.exists():
                require(process.poll() is None, 'Native fixture exited; inspect local log')
                require(time.monotonic() < deadline, 'Native fixture startup timeout')
                time.sleep(0.2)
            private = read(ready)
            target = plain(private['libraries'][0]['database'])
            require(target == work / 'catalogs/one.db', 'Native database escaped fixture')
            bridge_probe(private['nativeBridge'])
        finally:
            stop.write_text('stop', encoding='ascii')
            try:
                process.wait(timeout=30)
            except subprocess.TimeoutExpired:
                process.terminate()
                process.wait(timeout=15)
        require(process.returncode == 0, 'Native process did not stop cleanly')
    # Retain private control evidence locally; never put it in the public report.
    ready.rename(work / f'native-ready-private-{number}.json')
    stop.rename(work / f'native.stop.{number}')
    return {'exitCode': process.returncode, 'bridgeProbePassed': True}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--binary', type=Path, required=True)
    parser.add_argument('--work', type=Path, required=True)
    args = parser.parse_args()
    require(sys.platform == 'win32', 'This retained QA fixture is Windows-only')
    binary = plain(args.binary)
    work = plain(args.work)
    boundary = plain(ROOT / 'work/phase7')
    require(work != boundary and work.is_relative_to(boundary) and not work.exists(),
            'Use a fresh directory under work/phase7')
    require(binary.parent == plain(ROOT / 'work/desktop-target/debug/deps')
            and binary.is_file() and digest(binary) == BINARY_SHA256,
            'Use the recorded native 0.66 QA test binary')
    git = shutil.which('git')
    require(git is not None, 'git is required to check native source provenance')
    tree = subprocess.check_output([git, 'rev-parse', 'HEAD:src-tauri'], cwd=ROOT, text=True).strip()
    dirty = subprocess.check_output([git, 'status', '--porcelain', '--untracked-files=all',
                                     '--', 'src-tauri'], cwd=ROOT, text=True).strip()
    require(tree == NATIVE_TREE and not dirty, 'Native sources differ from the recorded binary')
    require(shutil.disk_usage(ROOT).free >= 256 * 1024**2,
            'At least 256 MiB free is required for this small catalog-only test')
    source = plain(Path.home() / 'AppData/Local' / PROFILE)
    config = read(source / 'app-config.json')
    require(config['db_storage_dir'] is None and config['current_library_id'] == 'default',
            'Retained generated QA profile layout changed')
    catalog = plain(source / 'libraries/default.db')
    files = [catalog] + [Path(str(catalog) + suffix) for suffix in ['-wal', '-shm']
                         if Path(str(catalog) + suffix).exists()]
    for path in files:
        require(plain(path).parent == catalog.parent and path.stat().st_size < 64 * 1024**2,
                'Unexpected QA catalog file or size')
    hashes = {path.name: digest(path) for path in files}
    work.mkdir(parents=True)
    (work / 'snapshot').mkdir()
    (work / 'catalogs').mkdir()
    report = {'passed': False, 'sourceVersion': '0.58.0', 'nativeVersion': '0.66.0',
              'nativeVersionProvenance': 'same pinned binary previously verified by status RPC',
              'nativeBinarySha256': BINARY_SHA256, 'nativeSourceTree': tree,
              'sourceQaProfile': PROFILE, 'copiedCatalogOnly': True,
              'accountFilesCopied': False, 'freshBuild': False, 'modelWeightsLoaded': False,
              'historicalDesktopProfileMigration': False, 'fixtureAddsOneEmptyAlbumAndFolder': True}
    try:
        for path in files:
            shutil.copy2(path, work / 'snapshot' / path.name)
        require(hashes == {path.name: digest(path) for path in files},
                'Source catalog changed during copying')
        copied = work / 'snapshot/default.db'
        before = snapshot(copied)
        photo_columns, photos = before['afiles']
        id_index = photo_columns.index('id')
        favorite_index = photo_columns.index('is_favorite')
        ids = sorted(row[id_index] for row in photos)
        favorites = sum(bool(row[favorite_index]) for row in photos)
        require(len(photos) == 3 and favorites == 1, 'Known legacy QA fixture content changed')
        vector_index = photo_columns.index('embeds')
        vector_count = sum(row[vector_index] is not None for row in photos)
        require(vector_count == 3, 'Known legacy QA vectors are missing')
        with sqlite3.connect(copied.as_uri() + '?mode=ro', uri=True) as db:
            source_schema_version = db.execute('pragma user_version').fetchone()[0]
        album_columns, albums = before['albums']
        for row in albums:
            require(plain(row[album_columns.index('path')]).is_relative_to(plain(ROOT / 'work')),
                    'Legacy album is outside generated project data')
        with sqlite3.connect(copied.as_uri() + '?mode=ro', uri=True) as db:
            with sqlite3.connect(work / 'catalogs/one.db') as target:
                db.backup(target)
        first = run_native(binary, work, 1)
        migrated = snapshot(work / 'catalogs/one.db')
        # Album insert + folder insert + inode update; the latter invalidates
        # the general catalog counter, but not discovery/scene policy counters.
        checks = compare(before, migrated, revision_deltas={
            'fusion_catalog_revision': 3, 'fusion_discovery_policy': 2,
            'fusion_scene_revision': 2}, allow_added_rows=True)
        report.update(sourcePhotos=len(photos), sourceFavorites=favorites,
                      sourceVectors=vector_count, sourcePhotoColumnCount=len(photo_columns),
                      sourceSchemaUserVersion=source_schema_version,
                      sourceTableCount=len(before), tableChecks=checks, nativeRuns=[first])
        columns, rows = migrated['afiles']
        require(sorted(row[columns.index('id')] for row in rows) == ids,
                'Photo identities changed')
        second = run_native(binary, work, 2)
        restarted = snapshot(work / 'catalogs/one.db')
        with sqlite3.connect((work / 'catalogs/one.db').as_uri() + '?mode=ro', uri=True) as db:
            target_schema_version = db.execute('pragma user_version').fetchone()[0]
        # add_to_db updates the fixture folder inode again on restart, even
        # when equal. All content rows and both policy counters must stay exact.
        restart_checks = compare(migrated, restarted, revision_deltas={
            'fusion_catalog_revision': 1, 'fusion_discovery_policy': 0,
            'fusion_scene_revision': 0}, allow_added_rows=False)
        require(hashes == {path.name: digest(path) for path in files},
                'Original catalog bytes changed')
        report.update(passed=True, sourcePhotos=len(photos), sourceFavorites=favorites,
                      nativePhotoIdsPreserved=True, favoritesPreserved=True,
                      sourceTableCount=len(before), tableChecks=checks,
                      allOriginalContentRowsPreserved=True, allOriginalColumnsRetained=True,
                      countersMonotonicAndGenerationsPreserved=True,
                      vectorBytesPreserved=True, targetSchemaUserVersion=target_schema_version,
                      restartContentRowsAndSchemasUnchanged=True,
                      restartTableChecks=restart_checks,
                      integrityAndForeignKeysPassed=True, sourceLibraryFilesUnchanged=True,
                      sourceLibraryFileSha256=hashes, nativeRuns=[first, second])
    except Exception as error:
        report['failure'] = str(error)
        raise
    finally:
        write(work / 'report.json', report)
    print(json.dumps({'passed': report['passed'], 'photos': report['sourcePhotos'],
                      'favorites': report['sourceFavorites'], 'tables': report['sourceTableCount'],
                      'restartContentUnchanged': report['restartContentRowsAndSchemasUnchanged'],
                      'report': str(work / 'report.json')}), flush=True)


if __name__ == '__main__':
    main()
