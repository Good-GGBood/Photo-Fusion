"""Durable, bounded add-only registration for native file notifications.

The watcher remains a hint source, not the catalog authority. Candidates are
persisted in the existing host SQLite database, observed unchanged on separate
worker passes, and then revalidated by the native desktop before one atomic
catalog insert. Missing/deleted files are never reflected as catalog deletes.
"""
from pathlib import Path
import hashlib
import heapq
import json
import os
import sqlite3
import stat
import time
import uuid

from fusion_media import media_kind
from fusion_native import NativeUnavailable, call
from fusion_watch import inside, key, original

CAPTURE_BUDGET = 16
PROCESS_BUDGET = 2
MAX_CANDIDATES = 4096
RECOVERY_DIR_BUDGET = 4
RECOVERY_ENTRY_BUDGET = 128
RECOVERY_INTERVAL = 300
MAX_RECOVERY_DIRS = 16384


def schema(cat):
    with cat.state() as db:
        db.executescript('''
        CREATE TABLE IF NOT EXISTS discovery_candidates(
          library TEXT NOT NULL,
          album_id INTEGER NOT NULL,
          path_key TEXT NOT NULL,
          path TEXT NOT NULL,
          relative_path TEXT NOT NULL,
          observed_size INTEGER,
          observed_mtime_ns TEXT,
          stable_passes INTEGER NOT NULL DEFAULT 0,
          attempts INTEGER NOT NULL DEFAULT 0,
          retry_after INTEGER NOT NULL DEFAULT 0,
          first_seen INTEGER NOT NULL,
          updated INTEGER NOT NULL,
          last_error TEXT,
          PRIMARY KEY(library,album_id,path_key)
        );
        CREATE INDEX IF NOT EXISTS discovery_candidate_ready
          ON discovery_candidates(retry_after,first_seen,library,path_key);
        CREATE TABLE IF NOT EXISTS discovery_candidate_state(
          library TEXT PRIMARY KEY,
          overflow INTEGER NOT NULL DEFAULT 0,
          epoch INTEGER NOT NULL DEFAULT 0,
          scan_epoch INTEGER NOT NULL DEFAULT 0,
          watch_token TEXT,
          scan_token TEXT,
          updated INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS discovery_watch_gaps(
          library TEXT PRIMARY KEY
        );
        CREATE TABLE IF NOT EXISTS discovery_scan_dirs(
          library TEXT NOT NULL,
          album_id INTEGER NOT NULL,
          path_key TEXT NOT NULL,
          path TEXT NOT NULL,
          relative_dir TEXT NOT NULL,
          cursor_key TEXT,
          cursor_name TEXT,
          attempts INTEGER NOT NULL DEFAULT 0,
          retry_after INTEGER NOT NULL DEFAULT 0,
          updated INTEGER NOT NULL,
          PRIMARY KEY(library,album_id,path_key)
        );
        CREATE INDEX IF NOT EXISTS discovery_scan_dir_ready
          ON discovery_scan_dirs(retry_after,library,relative_dir,path_key);
        ''')


def _album_rows(cat, library):
    with cat.db(library) as db:
        return [(row['id'], row['path']) for row in db.execute(
            'SELECT id,path FROM albums ORDER BY length(path) DESC,id')]


def _scan_info(cat, library):
    """Bind a recovery walk to one catalog identity and album policy set."""
    config = next(item for item in cat.config['libraries'] if item['id'] == library)
    database = Path(config['database']).resolve()
    identity = database.stat()
    with cat.db(library) as db:
        generation = db.execute(
            'SELECT generation FROM fusion_discovery_policy WHERE id=1'
        ).fetchone()[0]
        policies = [tuple(row) for row in db.execute('''SELECT
            id,path,file_types,small_image_filter,excluded_folders
            FROM albums ORDER BY length(path) DESC,id''')]
    if not isinstance(generation, str) or not generation:
        raise ValueError('图库发现来源无效')
    token = hashlib.sha256(json.dumps([
        str(database), str(identity.st_dev), str(identity.st_ino), generation,
        policies,
    ], ensure_ascii=True, separators=(',', ':')).encode()).hexdigest()
    return [(row[0], row[1]) for row in policies], token


def _candidate(path, albums):
    spelling = original(path)
    normalized = key(spelling)
    for album_id, root_value in albums:
        root = original(root_value)
        root_key = key(root)
        if normalized == root_key or not inside(normalized, root_key):
            continue
        try:
            relative = os.path.relpath(spelling, root)
        except ValueError:
            continue
        parts = Path(relative).parts
        if not parts or any(part in ('', '.', '..') for part in parts):
            continue
        return album_id, normalized, spelling, relative
    return None


def _observer_token(observer, library, values, unhealthy=False):
    """Return one monotonic-in-process receipt for lost notification coverage."""
    if not hasattr(observer, 'registration_session'):
        observer.registration_session = uuid.uuid4().hex
        observer.registration_loss = {}
    if values:
        observer.registration_loss[library] = max(
            max(values), observer.registration_loss.get(library, 0))
    # Keep the last loss receipt while unhealthy even after semantic discovery
    # acknowledges its notification. A genuinely newer loss still gets a token.
    sequence = observer.registration_loss.get(library) if values or unhealthy else None
    suffix = str(sequence) if sequence is not None else 'unhealthy' if unhealthy else 'unknown'
    return ':'.join((observer.registration_session,
                     str(getattr(observer, 'revision', 0)), suffix))


def _request_recovery(db, library, token, now, *, unhealthy=False, coverage_changed=False):
    row = db.execute('''SELECT overflow,updated,watch_token
        FROM discovery_candidate_state WHERE library=?''', (library,)).fetchone()
    if token is None and row:
        token = row['watch_token']
    if row and row['watch_token'] == token and not coverage_changed:
        # Repeated unhealthy snapshots are common; only schedule another
        # bounded pass after the previous one completed and its interval elapsed.
        if (not unhealthy or row['overflow']
                or now - row['updated'] < RECOVERY_INTERVAL):
            return
    db.execute('''INSERT INTO discovery_candidate_state(
        library,overflow,epoch,scan_epoch,watch_token,updated)
        VALUES (?,1,1,0,?,?) ON CONFLICT(library) DO UPDATE SET
        overflow=1,epoch=epoch+1,watch_token=excluded.watch_token,
        updated=excluded.updated''', (library, token, now))


def capture(cat, observer, enabled, now=None):
    """Persist a fair bounded snapshot without acknowledging semantic hints."""
    schema(cat)
    now = int(time.time() if now is None else now)
    added = 0
    for library in sorted(enabled):
        try:
            albums = _album_rows(cat, library)
            hints, overflow, healthy = observer.snapshot(
                library, CAPTURE_BUDGET)
        except (OSError, sqlite3.Error, ValueError):
            continue
        candidates = []
        seen = set()
        for path, sequence, _ in hints:
            value = _candidate(path, albums)
            if value and value[:2] not in seen:
                seen.add(value[:2])
                candidates.append((*value, sequence))
        with cat.state() as db:
            count = db.execute(
                'SELECT count(*) FROM discovery_candidates WHERE library=?',
                (library,),
            ).fetchone()[0]
            lost = [overflow] if overflow is not None else []
            for album_id, path_key, spelling, relative, sequence in candidates:
                existing = db.execute('''SELECT 1 FROM discovery_candidates
                    WHERE library=? AND album_id=? AND path_key=?''',
                    (library, album_id, path_key)).fetchone()
                if existing:
                    db.execute('''UPDATE discovery_candidates
                        SET path=?,relative_path=?,updated=?
                        WHERE library=? AND album_id=? AND path_key=?''',
                        (spelling, relative, now, library, album_id, path_key))
                    continue
                if count >= MAX_CANDIDATES:
                    lost.append(sequence)
                    continue
                db.execute('''INSERT INTO discovery_candidates(
                    library,album_id,path_key,path,relative_path,first_seen,updated)
                    VALUES (?,?,?,?,?,?,?)''',
                    (library, album_id, path_key, spelling, relative, now, now))
                count += 1
                added += 1
            gap = db.execute('SELECT 1 FROM discovery_watch_gaps WHERE library=?',
                             (library,)).fetchone()
            coverage_changed = False
            if not healthy and not gap:
                coverage_changed = db.execute(
                    'INSERT OR IGNORE INTO discovery_watch_gaps VALUES (?)', (library,)
                ).rowcount == 1
            elif healthy and gap:
                # New files may have arrived without hints after the last sweep
                # or before its cursor. Queue a fresh epoch without resetting it.
                coverage_changed = db.execute(
                    'DELETE FROM discovery_watch_gaps WHERE library=?', (library,)
                ).rowcount == 1
            if lost or not healthy or coverage_changed:
                token = _observer_token(observer, library, [
                    value for value in lost if type(value) is int], not healthy
                ) if lost or not healthy else None
                _request_recovery(db, library, token, now,
                                  unhealthy=not healthy, coverage_changed=coverage_changed)
    return added


def _recovery_rows(cat, enabled, now):
    """Seed or resume bounded directory walks; never enumerate recursively."""
    for library in sorted(enabled):
        try:
            albums, token = _scan_info(cat, library)
        except (OSError, sqlite3.Error, StopIteration, ValueError):
            continue
        with cat.state() as db:
            state = db.execute('''SELECT * FROM discovery_candidate_state
                WHERE library=?''', (library,)).fetchone()
            if not state or not state['overflow']:
                continue
            active = db.execute('''SELECT 1 FROM discovery_scan_dirs
                WHERE library=? LIMIT 1''', (library,)).fetchone()
            if active and state['scan_token'] == token:
                continue
            db.execute('DELETE FROM discovery_scan_dirs WHERE library=?',
                       (library,))
            if not albums:
                db.execute('''UPDATE discovery_candidate_state SET overflow=0,
                    scan_epoch=epoch,scan_token=NULL,updated=? WHERE library=?''',
                    (now, library))
                continue
            for album_id, path in albums:
                spelling = original(path)
                db.execute('''INSERT OR IGNORE INTO discovery_scan_dirs(
                    library,album_id,path_key,path,relative_dir,updated)
                    VALUES (?,?,?,?,?,?)''',
                    (library, album_id, key(spelling), spelling, '', now))
            db.execute('''UPDATE discovery_candidate_state SET
                scan_epoch=epoch,scan_token=?,updated=? WHERE library=?''',
                (token, now, library))

    markers = ','.join('?' for _ in enabled)
    if not markers:
        return []
    with cat.state() as db:
        return [dict(row) for row in db.execute(f'''SELECT *
            FROM discovery_scan_dirs WHERE library IN ({markers})
            AND retry_after<=? ORDER BY retry_after,library,
            length(relative_dir) DESC,path_key LIMIT ?''',
            [*sorted(enabled), now, RECOVERY_DIR_BUDGET])]


def _retry_directory(cat, row, message, now):
    attempts = row['attempts'] + 1
    delay = min(300, 2 ** min(attempts, 8))
    with cat.state() as db:
        db.execute('''UPDATE discovery_scan_dirs SET attempts=?,retry_after=?,
            updated=? WHERE library=? AND album_id=? AND path_key=?''',
            (attempts, now + delay, now, row['library'], row['album_id'],
             row['path_key']))


def _finish_directory(cat, row, now):
    with cat.state() as db:
        db.execute('''DELETE FROM discovery_scan_dirs WHERE library=?
            AND album_id=? AND path_key=?''',
            (row['library'], row['album_id'], row['path_key']))
        remaining = db.execute('''SELECT 1 FROM discovery_scan_dirs
            WHERE library=? LIMIT 1''', (row['library'],)).fetchone()
        if remaining:
            return
        state = db.execute('''SELECT epoch,scan_epoch FROM
            discovery_candidate_state WHERE library=?''',
            (row['library'],)).fetchone()
        if state and state['epoch'] == state['scan_epoch']:
            db.execute('''UPDATE discovery_candidate_state SET overflow=0,
                scan_token=NULL,updated=? WHERE library=?''',
                (now, row['library']))


def _entry_kind(entry):
    try:
        metadata = entry.stat(follow_symlinks=False)
    except OSError:
        return None
    attributes = getattr(metadata, 'st_file_attributes', 0)
    if entry.name.startswith('.') or entry.is_symlink() or attributes & (0x2 | 0x400):
        return None
    if stat.S_ISDIR(metadata.st_mode):
        return 'directory'
    if stat.S_ISREG(metadata.st_mode) and media_kind(entry.name):
        return 'file'
    return None


def _registered_names(cat, library, directory, names):
    if not names:
        return set()
    paths = {str(directory)}
    if os.name == 'nt':
        value = str(directory)
        paths.add('\\\\?\\UNC\\' + value[2:] if value.startswith('\\\\')
                  else '\\\\?\\' + value)
    marks = ','.join('?' for _ in names)
    path_marks = ','.join('?' for _ in paths)
    with cat.db(library) as db:
        return {row[0] for row in db.execute(f'''SELECT a.name FROM afolders f
            JOIN afiles a ON a.folder_id=f.id WHERE f.path COLLATE NOCASE
            IN ({path_marks}) AND a.name IN ({marks})''', [*sorted(paths), *names])}


def _recover_directory(cat, row, now):
    try:
        albums, _ = _scan_info(cat, row['library'])
        album = next((item for item in albums if item[0] == row['album_id']), None)
        root = original(album[1]) if album else None
        expected = original(Path(root) / row['relative_dir']) if root else None
        if not root or key(expected) != row['path_key'] or not inside(key(expected), key(root)):
            _finish_directory(cat, row, now)
            return 'stale'
        cursor = (row['cursor_key'], row['cursor_name']) \
            if row['cursor_key'] is not None else None
        order = lambda item: (os.path.normcase(item.name), item.name)
        with os.scandir(expected) as entries:
            selected = heapq.nsmallest(
                RECOVERY_ENTRY_BUDGET + 1,
                (entry for entry in entries if cursor is None or order(entry) > cursor),
                key=order,
            )
    except (FileNotFoundError, NotADirectoryError):
        if row['relative_dir']:
            _finish_directory(cat, row, now)
            return 'gone'
        _retry_directory(cat, row, '相册目录暂不可用', now)
        return 'retry'
    except (OSError, sqlite3.Error, StopIteration, ValueError) as error:
        _retry_directory(cat, row, error, now)
        return 'retry'

    page = selected[:RECOVERY_ENTRY_BUDGET]
    classified = [(entry, _entry_kind(entry)) for entry in page]
    registered = _registered_names(cat, row['library'], expected,
                                   [entry.name for entry, kind in classified
                                    if kind == 'file'])
    last = cursor
    with cat.state() as db:
        candidate_count = db.execute('''SELECT count(*) FROM
            discovery_candidates WHERE library=?''',
            (row['library'],)).fetchone()[0]
        directory_count = db.execute('''SELECT count(*) FROM
            discovery_scan_dirs WHERE library=?''',
            (row['library'],)).fetchone()[0]
        for entry, kind in classified:
            order = (os.path.normcase(entry.name), entry.name)
            if kind == 'directory':
                child = original(entry.path)
                child_key = key(child)
                # A nested album root is already seeded with its own policy.
                if not any(child_key == key(path) for album_id, path in albums
                           if album_id != row['album_id']):
                    exists = db.execute('''SELECT 1 FROM discovery_scan_dirs
                        WHERE library=? AND album_id=? AND path_key=?''',
                        (row['library'], row['album_id'], child_key)).fetchone()
                    if not exists and directory_count >= MAX_RECOVERY_DIRS:
                        break
                    relative = os.path.relpath(child, root)
                    db.execute('''INSERT OR IGNORE INTO discovery_scan_dirs(
                        library,album_id,path_key,path,relative_dir,updated)
                        VALUES (?,?,?,?,?,?)''',
                        (row['library'], row['album_id'], child_key, child,
                         relative, now))
                    if not exists:
                        directory_count += 1
            elif kind == 'file' and entry.name not in registered:
                value = _candidate(entry.path, albums)
                if value:
                    album_id, path_key, spelling, relative = value
                    exists = db.execute('''SELECT 1 FROM discovery_candidates
                        WHERE library=? AND album_id=? AND path_key=?''',
                        (row['library'], album_id, path_key)).fetchone()
                    if not exists and candidate_count >= MAX_CANDIDATES:
                        break
                    db.execute('''INSERT OR IGNORE INTO discovery_candidates(
                        library,album_id,path_key,path,relative_path,
                        first_seen,updated) VALUES (?,?,?,?,?,?,?)''',
                        (row['library'], album_id, path_key, spelling, relative,
                         now, now))
                    if not exists:
                        candidate_count += 1
            last = order
        if last != cursor:
            db.execute('''UPDATE discovery_scan_dirs SET cursor_key=?,
                cursor_name=?,attempts=0,retry_after=0,updated=? WHERE
                library=? AND album_id=? AND path_key=?''',
                (*last, now, row['library'], row['album_id'], row['path_key']))
    if len(selected) <= RECOVERY_ENTRY_BUDGET and (not selected or last == (
            os.path.normcase(selected[-1].name), selected[-1].name)):
        _finish_directory(cat, row, now)
        return 'complete'
    return 'partial'


def recover(cat, enabled, now=None):
    schema(cat)
    now = int(time.time() if now is None else now)
    results = []
    for row in _recovery_rows(cat, enabled, now):
        results.append(_recover_directory(cat, row, now))
    return results


def _remove(cat, row):
    with cat.state() as db:
        db.execute('''DELETE FROM discovery_candidates
            WHERE library=? AND album_id=? AND path_key=?''',
            (row['library'], row['album_id'], row['path_key']))


def _retry(cat, row, message, now):
    attempts = row['attempts'] + 1
    delay = min(300, 2 ** min(attempts, 8))
    with cat.state() as db:
        db.execute('''UPDATE discovery_candidates
            SET attempts=?,retry_after=?,last_error=?,updated=?
            WHERE library=? AND album_id=? AND path_key=?''',
            (attempts, now + delay, str(message)[:600], now,
             row['library'], row['album_id'], row['path_key']))


def _observe(cat, row, native_call, now):
    path = Path(row['path'])
    try:
        metadata = path.stat(follow_symlinks=False)
    except (FileNotFoundError, NotADirectoryError):
        _remove(cat, row)
        return 'gone'
    except OSError as error:
        _retry(cat, row, error, now)
        return 'retry'
    if not stat.S_ISREG(metadata.st_mode) or not media_kind(path.name):
        _remove(cat, row)
        return 'ignored'

    signature = (metadata.st_size, str(metadata.st_mtime_ns))
    if (row['observed_size'], row['observed_mtime_ns']) != signature:
        with cat.state() as db:
            db.execute('''UPDATE discovery_candidates
                SET observed_size=?,observed_mtime_ns=?,stable_passes=1,
                    attempts=0,retry_after=?,last_error=NULL,updated=?
                WHERE library=? AND album_id=? AND path_key=?''',
                (*signature, now + 1, now,
                 row['library'], row['album_id'], row['path_key']))
        return 'observed'

    try:
        with path.open('rb') as source:
            digest = hashlib.file_digest(source, 'sha256').hexdigest()
        after = path.stat(follow_symlinks=False)
    except (OSError, ValueError) as error:
        _retry(cat, row, error, now)
        return 'retry'
    if (after.st_size, str(after.st_mtime_ns)) != signature:
        with cat.state() as db:
            db.execute('''UPDATE discovery_candidates
                SET observed_size=?,observed_mtime_ns=?,stable_passes=1,
                    attempts=0,retry_after=?,last_error=NULL,updated=?
                WHERE library=? AND album_id=? AND path_key=?''',
                (after.st_size, str(after.st_mtime_ns), now + 1, now,
                 row['library'], row['album_id'], row['path_key']))
        return 'changed'

    try:
        result = native_call(cat.config, 'discovery_register', {
            'library': row['library'],
            'album_id': row['album_id'],
            'relative_path': row['relative_path'],
            'sha256': digest,
        })
    except (NativeUnavailable, OSError, ValueError, sqlite3.Error) as error:
        _retry(cat, row, error, now)
        return 'retry'
    state = result.get('state') if isinstance(result, dict) else None
    if state not in {'inserted', 'existing', 'excluded', 'unsupported'}:
        _retry(cat, row, '电脑返回了无效的文件登记状态', now)
        return 'retry'
    if state == 'inserted' and (type(result.get('id')) is not int or result['id'] <= 0):
        _retry(cat, row, '电脑返回了无效的照片编号', now)
        return 'retry'
    # Deleting the receipt after the catalog commit is intentionally safe. If
    # the process exits first, the native add-only action returns "existing".
    _remove(cat, row)
    return state


def process(cat, enabled, native_call=None, now=None):
    schema(cat)
    native_call = call if native_call is None else native_call
    now = int(time.time() if now is None else now)
    markers = ','.join('?' for _ in enabled)
    if not markers:
        return []
    with cat.state() as db:
        rows = [dict(row) for row in db.execute(f'''SELECT * FROM discovery_candidates
            WHERE library IN ({markers}) AND retry_after<=?
            ORDER BY first_seen,library,album_id,path_key LIMIT ?''',
            [*sorted(enabled), now, PROCESS_BUDGET])]
    results = []
    for row in rows:
        try:
            current = _candidate(row['path'], _album_rows(cat, row['library']))
            if not current or current[0] != row['album_id'] \
                    or current[3] != row['relative_path']:
                _remove(cat, row)
                results.append('stale')
                continue
            results.append(_observe(cat, row, native_call, now))
        except (OSError, sqlite3.Error, ValueError) as error:
            _retry(cat, row, error, now)
            results.append('retry')
    return results


def automatic(cat, observer, enabled, native_call=None, now=None):
    capture(cat, observer, enabled, now)
    recover(cat, enabled, now)
    return process(cat, enabled, native_call, now)
