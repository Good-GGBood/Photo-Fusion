"""Shared native collections with durable create receipts and field preconditions.

Reuse LibrePhotos' album API, including its title-free membership endpoint.
Receipts live in the same native SQLite transaction as the collection, so a
lost response cannot create a duplicate. No media files are changed here.
"""
import hashlib
import json
import re
import time

from fusion_conflicts import MetadataConflict


def _title(value):
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > 150:
        raise ValueError('请填写 1 至 150 字的相册名称')
    return value.strip()


def _photos(cat, grant, values, library):
    if not isinstance(values, list) or len(values) > 1000 or any(not isinstance(v, str) for v in values):
        raise ValueError('每批最多整理 1000 张已选照片')
    selected = {(p['library'], p['id']): p for p in (cat.photo(v, grant) for v in values)}
    if any(p['library'] != library for p in selected.values()):
        raise PermissionError('照片和相册需要属于同一已授权图库')
    return list(selected.values())


def create_album(cat, grant, config, user_id, data):
    title = _title(data.get('title'))
    library = grant['upload_library'] if grant else config['currentLibrary']
    if data.get('select_all'):
        raise ValueError('请先明确选择要加入相册的照片')
    values = data.get('photos', [])
    if not isinstance(values, list) or len(values) > 1000 or any(not isinstance(v, str) for v in values):
        raise ValueError('每批最多整理 1000 张已选照片')
    key = data.get('fusion_operation_id')
    if key is not None and (not isinstance(key, str) or not re.fullmatch(r'[A-Za-z0-9_.:-]{20,128}', key)):
        raise ValueError('相册操作编号无效')
    fingerprint = hashlib.sha256(json.dumps(dict(kind='album_create', title=title, photos=sorted(set(values))), sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    if key is not None:
        # Reserve the route before the native transaction. If the phone's upload
        # target changes while its response is lost, a retry still uses the old
        # library. A crash before creation leaves a resumable route, not a second
        # collection. Authorization is rechecked before accessing its contents.
        with cat.state() as state:
            state.execute('BEGIN IMMEDIATE')
            route = state.execute('SELECT * FROM operation_routes WHERE user_id=? AND operation_id=?', (user_id, key)).fetchone()
            if route:
                if route['kind'] != 'album_create' or route['fingerprint'] != fingerprint:
                    raise ValueError('同一个操作编号对应了不同内容，请保留修改并重新创建相册')
                library = route['library']
            else:
                if library not in {lib['id'] for lib in cat.libraries(grant)}:
                    raise PermissionError('相册目标图库未授权')
                state.execute('INSERT INTO operation_routes VALUES (?,?,?,?,?,?)', (user_id, key, 'album_create', fingerprint, library, int(time.time())))
    if library not in {lib['id'] for lib in cat.libraries(grant)}:
        raise PermissionError('相册目标图库未授权')
    changed = False
    with cat.db(library, True) as c:
        c.execute('BEGIN IMMEDIATE')
        receipt = c.execute('SELECT * FROM fusion_operation_receipts WHERE user_id=? AND operation_id=?', (user_id, key)).fetchone() if key is not None else None
        if receipt:
            if receipt['kind'] != 'album_create' or receipt['fingerprint'] != fingerprint:
                raise ValueError('同一个操作编号对应了不同内容，请保留修改并重新创建相册')
            local = receipt['local_id']
            row = c.execute('SELECT name FROM acollections WHERE id=?', (local,)).fetchone()
            if row is None:
                raise PermissionError('此操作创建的相册已被删除，不会重复创建')
            title = row['name']
        else:
            selected = _photos(cat, grant, values, library)
            now = int(time.time())
            local = c.execute('INSERT INTO acollections(name,sort_order,created_at,updated_at) VALUES (?,0,?,?)', (title, now, now)).lastrowid
            for p in selected:
                c.execute('INSERT INTO acollections_files VALUES (?,?,?)', (local, p['id'], now))
            if key is not None:
                c.execute('INSERT INTO fusion_operation_receipts(user_id,operation_id,kind,fingerprint,local_id,created_at) VALUES (?,?,?,?,?,?)', (user_id, key, 'album_create', fingerprint, local, now))
            changed = True
    wire = cat.wire_id('album', library, local)
    if changed:
        cat.changed()
    return dict(id=wire, title=title, status=True)


def edit_album(cat, grant, wire, data, method):
    # Directory albums have a different wire kind and cannot be changed here.
    library, local = cat.local_id('album', wire, grant)
    if method not in ('POST', 'PATCH', 'DELETE'):
        raise ValueError('相册操作方式无效')
    title = _title(data['title']) if 'title' in data else None
    expected = data.get('fusion_preconditions')
    if expected is not None and (not isinstance(expected, dict) or set(expected) != {'title'} or not isinstance(expected['title'], str)):
        raise ValueError('相册原名称无效')
    added = _photos(cat, grant, data.get('photos', []), library)
    removed = _photos(cat, grant, data.get('removedPhotos', []), library)
    if any(key in data for key in ('locked', 'cover_photo')):
        raise ValueError('此收藏集暂不支持锁定或指定封面')
    changed = False
    with cat.db(library, True) as c:
        c.execute('BEGIN IMMEDIATE')
        row = c.execute('SELECT name FROM acollections WHERE id=?', (local,)).fetchone()
        if method == 'DELETE':
            changed = c.execute('DELETE FROM acollections WHERE id=?', (local,)).rowcount > 0
        else:
            if row is None:
                raise PermissionError('相册已删除或未授权')
            current = row['name']
            if title is not None:
                base = expected['title'] if expected is not None else None
                if 'fusion_preconditions' in data and current != title and (expected is None or current != base):
                    raise MetadataConflict([dict(album_id=wire, field='title', base=base, current=current, requested=title)])
                if current != title:
                    c.execute('UPDATE acollections SET name=? WHERE id=?', (title, local))
                    changed = True
            for p in added:
                changed = c.execute('INSERT OR IGNORE INTO acollections_files VALUES (?,?,?)', (local, p['id'], int(time.time()))).rowcount > 0 or changed
            for p in removed:
                changed = c.execute('DELETE FROM acollections_files WHERE collection_id=? AND file_id=?', (local, p['id'])).rowcount > 0 or changed
            if changed:
                c.execute('UPDATE acollections SET updated_at=? WHERE id=?', (int(time.time()), local))
            title = title if title is not None else current
    if changed:
        cat.changed()
    return None if method == 'DELETE' else dict(id=wire, status=True, title=title)
