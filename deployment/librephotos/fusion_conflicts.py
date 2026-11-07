"""Field-level preconditions for the existing mobile outbox.

The SQLite write lock covers both comparison and update. Unrelated fields do
not conflict, and a lost successful response can be retried idempotently.
"""
import contextlib
import time
from fusion_media import VIDEO


class MetadataConflict(Exception):
    def __init__(self, conflicts):
        self.conflicts = conflicts
        super().__init__('电脑上的同一项内容已更改，请在手机同步状态中选择保留哪份修改')


def apply_metadata(cat, photos, field, value, guarded=False, expected=None):
    if field not in ('comments', 'is_favorite', 'hidden', 'trashed'):
        raise ValueError('不支持的照片操作')
    boolean = field != 'comments'
    if (boolean and type(value) != bool) or (not boolean and (not isinstance(value, str) or len(value) > 4000)):
        raise ValueError('照片修改值无效')
    photos = list({p['image_hash']: p for p in photos}.values())
    if not 1 <= len(photos) <= 500:
        raise ValueError('每批最多修改 500 张照片')
    if expected is not None:
        if not isinstance(expected, dict) or set(expected) - {p['image_hash'] for p in photos}:
            raise ValueError('照片修改的原值无效')
        if any(type(x) != (bool if boolean else str) for x in expected.values()):
            raise ValueError('照片修改的原值类型无效')
    conflicts = []
    changed = False
    with contextlib.ExitStack() as stack:
        connections = {lib: stack.enter_context(cat.db(lib, True)) for lib in sorted({p['library'] for p in photos})}
        # Deterministic locking order also handles a phone granted several libraries.
        for c in connections.values():
            c.execute('BEGIN IMMEDIATE')
        targets = {}
        for p in photos:
            c = connections[p['library']]
            row = c.execute('SELECT a.*,COALESCE(s.hidden,0) AS fusion_hidden,COALESCE(s.trashed,0) AS fusion_trashed FROM afiles a LEFT JOIN fusion_photo_state s ON s.file_id=a.id WHERE a.id=?', (p['id'],)).fetchone()
            if row is None:
                raise PermissionError('照片已移除或无权访问')
            current = bool(row['fusion_' + field]) if field in ('hidden', 'trashed') else (bool(row[field]) if boolean else row[field] or '')
            known = expected is not None and p['image_hash'] in expected
            base = expected[p['image_hash']] if known else None
            if guarded and current != value and (not known or current != base):
                conflicts.append(dict(image_hash=p['image_hash'], field=field, base=base, current=current, requested=value))
            ids = {p['id']}
            if field in ('hidden', 'trashed'):
                if row['live_photo_video_id']:
                    ids.add(row['live_photo_video_id'])
                ids.update(r[0] for r in c.execute('SELECT id FROM afiles WHERE live_photo_video_id=?', (p['id'],)))
                if row['content_identifier']:
                    ids.update(r[0] for r in c.execute('SELECT id FROM afiles WHERE folder_id=? AND content_identifier=? AND file_type<>? AND (file_type=? OR ?=?)', (row['folder_id'], row['content_identifier'], row['file_type'], VIDEO, row['file_type'], VIDEO)))
            targets.setdefault(p['library'], set()).update(ids)
        if conflicts:
            raise MetadataConflict(conflicts)
        for lib, ids in targets.items():
            c = connections[lib]
            for file_id in ids:
                if field in ('comments', 'is_favorite'):
                    stored=int(value) if boolean else value
                    update=c.execute('UPDATE afiles SET ' + field + '=? WHERE id=? AND COALESCE('+field+','+('0' if boolean else "''")+')<>?', (stored,file_id,stored))
                    changed = changed or update.rowcount > 0
                else:
                    state=c.execute('SELECT '+field+' FROM fusion_photo_state WHERE file_id=?',(file_id,)).fetchone()
                    if (bool(state[0]) if state else False)==value:
                        continue
                    c.execute('INSERT OR IGNORE INTO fusion_photo_state(file_id) VALUES (?)', (file_id,))
                    if field == 'trashed':
                        c.execute('UPDATE fusion_photo_state SET trashed=?,trashed_at=? WHERE file_id=?', (int(value), int(time.time()) if value else None, file_id))
                        if value and c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='duplicate_group_items'").fetchone():
                            c.execute('DELETE FROM duplicate_group_items WHERE file_id=?', (file_id,))
                    else:
                        c.execute('UPDATE fusion_photo_state SET hidden=? WHERE file_id=?', (int(value), file_id))
                    changed = True
    if changed:
        cat.changed()
