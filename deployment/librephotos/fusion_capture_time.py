"""Shared native capture-time edits; original image/video bytes stay untouched.

Adapts MIT LibrePhotos' manual-time precedence and scoped operation receipts.
The computer's local clock interprets an unzoned wall time. An explicit offset
identifies an instant, including a repeated DST hour. Readers get both the real
instant and the computer's calendar date instead of guessing on the phone.
"""
import datetime as dt
import hashlib
import json
import os
import re
import time

from fusion_file_plan import FileOperationError
from fusion_permissions import permit

WALL = re.compile(r'^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}$')
OFFSET = re.compile(r'^([+-])([0-9]{2}):([0-9]{2})$')
EPOCH = dt.datetime(1970, 1, 1, tzinfo=dt.timezone.utc)


def computer_zone():
    # Existing bundled dateutil avoids Windows CRT's negative-epoch limit and
    # reads the actual Windows timezone rules without changing OS settings.
    from dateutil.tz import tzlocal, tzwinlocal
    return tzwinlocal() if os.name == 'nt' else tzlocal()


def local_time(seconds, zone=None):
    return (EPOCH + dt.timedelta(seconds=seconds)).astimezone(zone if zone is not None else computer_zone())


def offset_text(value):
    minutes = int(value.total_seconds() // 60)
    return ('+' if minutes >= 0 else '-') + f'{abs(minutes) // 60:02}:{abs(minutes) % 60:02}'


def resolve_time(wall, offset=None, zone=None):
    zone = zone if zone is not None else computer_zone()
    if not isinstance(wall, str) or not WALL.fullmatch(wall):
        raise ValueError('请输入 YYYY-MM-DD HH:mm:ss 格式的有效拍摄时间')
    try:
        value = dt.datetime.fromisoformat(wall)
    except ValueError as error:
        raise ValueError('拍摄日期或时间无效') from error
    if offset is not None:
        match = OFFSET.fullmatch(offset) if isinstance(offset, str) else None
        if not match or int(match[2]) > 14 or int(match[3]) > 59 or int(match[2]) == 14 and int(match[3]) != 0:
            raise ValueError('时区偏移应为 -14:00 至 +14:00')
        minutes = (int(match[2]) * 60 + int(match[3])) * (1 if match[1] == '+' else -1)
        try:
            seconds = int(value.replace(tzinfo=dt.timezone(dt.timedelta(minutes=minutes))).timestamp())
            local_time(seconds, zone)  # Validate representability before committing.
            return seconds
        except (OverflowError, OSError, ValueError) as error:
            raise ValueError('拍摄时间超出支持范围') from error
    candidates = set()
    for fold in (0, 1):
        candidate = value.replace(fold=fold, tzinfo=zone)
        try:
            seconds = int(candidate.timestamp())
            if local_time(seconds, zone).replace(tzinfo=None) == value:
                candidates.add(seconds)
        except (OverflowError, OSError, ValueError):
            continue
    if len(candidates) != 1:
        raise FileOperationError('fusion_time_ambiguous' if candidates else 'fusion_time_invalid',
            '电脑时区内这个时间出现两次，请补充 UTC 偏移' if candidates else '电脑时区内不存在这个时间，请检查日期和时区', 400)
    return candidates.pop()


def describe(photo, zone=None):
    seconds = photo['taken_date']
    manual = bool(photo.get('capture_manual'))
    source = photo.get('capture_source_seconds') if manual else seconds
    date = local_time(seconds, zone) if seconds is not None else None
    value = dict(epoch_ms=seconds * 1000 if seconds is not None else None,
        wall_clock=f'{date.year:04}-{date.month:02}-{date.day:02}T{date.hour:02}:{date.minute:02}:{date.second:02}' if date else None,
        utc_offset=offset_text(date.utcoffset()) if date else None,
        manual=manual, source_epoch_ms=source * 1000 if source is not None else None)
    identity = [photo['incarnation'], photo['size'], photo['modified_at'], photo.get('e_date_time'), value]
    value['revision'] = hashlib.sha256(json.dumps(identity, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    value['catalog_revision'] = str(photo.get('version', 0))
    return value


def day_key(seconds, zone=None):
    return local_time(seconds, zone).date().isoformat() if seconds is not None else None


def _row_photo(cat, library, file_id, connection):
    # Same read model as every photo API; no second photos/metadata store.
    row = connection.execute('''SELECT a.*,i.token AS incarnation,
        t.file_id IS NOT NULL AS capture_manual,t.source_seconds AS capture_source_seconds,
        COALESCE(v.value,0) AS version
        FROM afiles a JOIN fusion_file_incarnations i ON i.file_id=a.id
        LEFT JOIN fusion_capture_time t ON t.file_id=a.id
        LEFT JOIN fusion_photo_versions v ON v.file_id=a.id WHERE a.id=?''', (file_id,)).fetchone()
    if row is None:
        raise FileOperationError('fusion_time_missing', '照片已移除，请刷新图库', 410)
    return dict(row, library=library)


def change(cat, grant, user_id, photo_id, request):
    permit(grant, 'edit')
    if not isinstance(request, dict) or set(request) - {'operation_id', 'base_revision', 'action', 'wall_clock', 'utc_offset'}:
        raise ValueError('拍摄时间修改请求无效')
    operation = request.get('operation_id')
    if not isinstance(operation, str) or not re.fullmatch(r'[A-Za-z0-9_.:-]{20,128}', operation):
        raise ValueError('拍摄时间操作编号无效')
    if not isinstance(request.get('base_revision'), str) or not re.fullmatch('[a-f0-9]{64}', request['base_revision']):
        raise ValueError('拍摄时间原版本无效')
    action = request.get('action')
    if action not in ('set', 'reset') or action == 'reset' and set(request) & {'wall_clock', 'utc_offset'}:
        raise ValueError('拍摄时间操作类型无效')
    requested = resolve_time(request.get('wall_clock'), request.get('utc_offset'), cat.capture_zone) if action == 'set' else None
    photo = cat.photo(photo_id, grant)
    library = photo['library']
    fingerprint = hashlib.sha256(json.dumps([photo_id, request], sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    with cat.state() as host:
        host.execute('BEGIN IMMEDIATE')
        host.execute('INSERT OR IGNORE INTO operation_routes VALUES(?,?,?,?,?,?)', (user_id, operation, 'capture_time', fingerprint, library, int(time.time())))
        route = host.execute('SELECT * FROM operation_routes WHERE user_id=? AND operation_id=?', (user_id, operation)).fetchone()
        if (route['kind'], route['fingerprint'], route['library']) != ('capture_time', fingerprint, library):
            raise FileOperationError('operation_reused', '同一操作编号不能用于不同修改', 409)
    with cat.db(library, True) as connection:
        connection.execute('BEGIN IMMEDIATE')
        current = _row_photo(cat, library, photo['id'], connection)
        saved = connection.execute('SELECT * FROM fusion_capture_time_receipts WHERE user_id=? AND operation_id=?', (user_id, operation)).fetchone()
        if saved:
            if saved['fingerprint'] != fingerprint:
                raise FileOperationError('operation_reused', '同一操作编号不能用于不同修改', 409)
            if saved['incarnation'] != current['incarnation']:
                raise FileOperationError('fusion_time_identity', '照片身份已改变，旧时间操作不能用于替换后的文件', 409)
        else:
            view = describe(current, cat.capture_zone)
            if view['revision'] != request['base_revision']:
                raise FileOperationError('fusion_time_conflict', '电脑上的拍摄时间或照片已改变，请同步后重新确认', 409, dict(current=view))
            if action == 'set':
                connection.execute('''INSERT INTO fusion_capture_time(file_id,manual_seconds,source_seconds,updated_at)
                    VALUES(?,?,?,?) ON CONFLICT(file_id) DO UPDATE SET manual_seconds=excluded.manual_seconds,updated_at=excluded.updated_at''',
                    (photo['id'], requested, current['taken_date'], int(time.time())))
                effective = requested
            else:
                effective = current['capture_source_seconds'] if current['capture_manual'] else current['taken_date']
                connection.execute('DELETE FROM fusion_capture_time WHERE file_id=?', (photo['id'],))
            connection.execute('UPDATE afiles SET taken_date=? WHERE id=? AND taken_date IS NOT ?', (effective, photo['id'], effective))
            result = describe(_row_photo(cat, library, photo['id'], connection), cat.capture_zone)
            connection.execute('INSERT INTO fusion_capture_time_receipts VALUES(?,?,?,?,?,?,?)',
                (user_id, operation, fingerprint, photo['id'], current['incarnation'], json.dumps(result), int(time.time())))
    cat.changed()
    # A lost old acknowledgement never paints its old value over a newer edit.
    fresh = cat.photo(photo_id, grant)
    sync = cat.sync_photo(fresh, user_id)
    # Feed serialization stays stable between polls. A direct receipt has no
    # feed-row timestamp until the next pull, so supply it only in this reply.
    sync['last_modified'] = int(time.time() * 1000)
    return dict(operation_id=operation, replayed=bool(saved), capture_time=describe(fresh, cat.capture_zone), photo=sync)
