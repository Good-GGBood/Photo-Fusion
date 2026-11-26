"""One-shot desktop owner adapter to the SAME durable file journal.

Runs with the already bundled Python, without Django, HTTP or a phone account.
The private native request is never accepted by the public API request parser.
Original IO, checksums, cross-volume staging and recovery stay in the existing
fusion_file_execution / fusion_file_io implementation.
"""
import os
import sys

# The LibrePhotos directory also contains its frozen Python 3.11 extensions.
# A one-shot desktop worker uses the existing Python 3.13 runtime. Admit only
# our plain fusion_*.py adapters, never put that other runtime on sys.path.
# Imported by the official service, its normal 3.11 import context stays intact.
if __name__ == '__main__':
    _root = os.path.dirname(os.path.abspath(__file__))
    sys.path[:] = [p for p in sys.path if os.path.normcase(os.path.abspath(p)) != os.path.normcase(_root)]
    import importlib.abc
    import importlib.util

    class _Adapters(importlib.abc.MetaPathFinder):
        def find_spec(self, fullname, path=None, target=None):
            if fullname.startswith('fusion_') and '.' not in fullname:
                source = os.path.join(_root, fullname + '.py')
                if os.path.isfile(source):
                    return importlib.util.spec_from_file_location(fullname, source)
            return None

    sys.meta_path.insert(0, _Adapters())
    sys.modules['fusion_local_files'] = sys.modules[__name__]

import hashlib
import json
from pathlib import Path
import sqlite3
import time
import uuid

from fusion_catalog import Catalog
import fusion_file_io as files
from fusion_file_plan import FileOperationError, _resources, position, same_position, token, valid_name, plan as shared_plan
from fusion_file_operations import _json, public, read

OWNER = 0
ORIGIN = 'photo-fusion-desktop-file-v1'


def native_plan(cat, request):
    spec = request['native']
    if spec.get('origin') != ORIGIN:
        raise FileOperationError('invalid_native_plan', '电脑文件任务来源无效')
    grant = dict(libraries=_json([spec['library']]), user_id=OWNER)
    photo = cat.photo(request['photo_id'], grant)
    current = position(cat, photo)
    if not same_position(request['base'],current) or photo['library'] != spec['library']:
        raise FileOperationError('fusion_file_conflict', '照片位置或原片已经变化，请刷新后重试', 409)
    if not os.path.samefile(spec['file_path'], photo['path']):
        raise FileOperationError('fusion_file_conflict', '照片路径已经变化', 409)
    action = spec['action']
    if action == 'move':
        with cat.db(photo['library']) as c:
            actual = c.execute('SELECT path FROM afolders WHERE id=?', (spec['target_folder_id'],)).fetchone()
        if not actual or not os.path.samefile(actual['path'], spec['target_path']):
            raise FileOperationError('invalid_target', '目标文件夹已经变化', 409)
    if action == 'rename' or action == 'move' and spec['policy'] != 'replace':
        value = shared_plan(cat, grant, request)
        value['native_origin'] = ORIGIN
        return value

    resources = _resources(cat, photo)
    target_id, album_id = photo['folder_id'], photo['album_id']
    target = Path(photo['path']).parent
    if action == 'move':
        from fusion_file_plan import folder
        library, dest = folder(cat, grant, request['target_folder'])
        if library != photo['library'] or not os.path.samefile(dest['path'], spec['target_path']):
            raise FileOperationError('invalid_target', '目标文件夹已经变化', 409)
        target_id, album_id, target = dest['id'], dest['album_id'], Path(dest['path'])
        for item in resources:
            kind = item.get('file_type')
            if kind in (1, 2, 3) and (not dest['file_types'] & {1: 1, 2: 2, 3: 4}[kind]
                    or kind != 2 and (dest['small_image_filter'] or 0) > max(item['width'] or 0, item['height'] or 0)):
                raise FileOperationError('excluded_target', '目标目录的筛选会隐藏照片或配套资源')
    elif action == 'move_out':
        target = Path(spec['target_path']).resolve(strict=True)
        if not target.is_dir():
            raise FileOperationError('invalid_target', '目标文件夹不可用')
        # A catalog destination must keep identity, rather than remove the row.
        with cat.db(photo['library']) as c:
            for row in c.execute('SELECT path FROM afolders'):
                if Path(row['path']).is_dir() and os.path.samefile(row['path'], target):
                    raise FileOperationError('catalog_target', '目标已在图库中，请使用图库内移动')
        album_id = None
    elif action != 'delete':
        raise FileOperationError('invalid_operation', '电脑文件任务类型无效')

    source_ids = {r['id'] for r in resources if r['id'] is not None}
    stem = Path(photo['name']).stem
    policy = spec.get('policy', 'keep_both')
    for attempt in range(1000):
        name = stem + (f' ({attempt})' if attempt else '')
        for item in resources:
            item['new_name'] = valid_name(name + item['suffix'])
            item['destination'] = str(target / item['new_name']) if action != 'delete' else None
        if action == 'delete':
            break
        collisions = [r for r in resources if files.lexists(r['destination'])
                      and not os.path.samefile(r['source'], r['destination'])]
        if not collisions or policy == 'replace':
            break
    else:
        raise FileOperationError('no_free_name', '未找到可用的新文件名')
    keys = [os.path.normcase(r['destination']) for r in resources if r['destination']]
    if len(keys) != len(set(keys)):
        raise FileOperationError('component_collision', '配套文件的新名称相互冲突')

    retired = []
    if action != 'delete' and policy == 'replace':
        with cat.db(photo['library']) as c:
            rows = [dict(r) for r in c.execute('SELECT a.*,f.path,f.album_id FROM afiles a JOIN afolders f ON f.id=a.folder_id')]
        retired_paths = set()
        incoming_paths = {os.path.normcase(r['destination']) for r in resources}
        for item in resources:
            dest = Path(item['destination'])
            if not files.lexists(dest) or os.path.samefile(files._native_path(item['source']), files._native_path(dest)):
                continue
            found = next((r for r in rows if Path(r['path']) == dest.parent and r['name'].casefold() == dest.name.casefold()), None)
            old_group = None
            if found:
                owners = [r for r in rows if r['live_photo_video_id'] == found['id']]
                if found['id'] in source_ids or len(owners) > 1:
                    raise FileOperationError('shared_target', '目标包含共享资源，未拆分文件')
                owner = owners[0] if owners else found
                if owners and os.path.normcase(str(Path(owner['path']) / owner['name'])) not in incoming_paths:
                    raise FileOperationError('shared_target', '目标配套资源还属于其他照片，未替换它')
                old = cat.photos(grant, True, only_id=owner['id'])
                if len(old) != 1:
                    raise FileOperationError('shared_target', '目标照片身份不可用，请先整理目标')
                old_group = _resources(cat, old[0])
            for old in old_group or [dict(source=str(dest), id=None, folder_id=target_id, album_id=album_id, name=dest.name)]:
                key = os.path.normcase(old['source'])
                if key in retired_paths:
                    continue
                if old['id'] in source_ids or key in {os.path.normcase(r['source']) for r in resources}:
                    raise FileOperationError('shared_target', '目标资源与原片共享，未执行替换')
                retired_paths.add(key)
                retired.append(dict(old, destination=None, new_name=old['name'], retired=True))
    return dict(library=photo['library'], photo_id=photo['id'], image_hash=photo['image_hash'], photo_uuid=photo['uuid'],
                operation=request['operation'], base=current, folder_id=target_id, album_id=album_id,
                resources=resources + retired, native_origin=ORIGIN, remove_rows=action in ('delete', 'move_out'),
                unchanged=action != 'delete' and all(r['source'] == r['destination'] for r in resources),
                result=dict(name=resources[0]['new_name'], folder=token(cat, photo['library'], target_id), trashed=photo['trashed']))


def enqueue(cat, spec):
    if isinstance(spec,dict) and spec.get('scope')=='copy':
        from fusion_copy_files import enqueue as enqueue_copy
        return enqueue_copy(cat,spec)
    if isinstance(spec,dict) and spec.get('scope')=='folder_recycle':
        from fusion_folder_recycle import enqueue as enqueue_recycle
        return enqueue_recycle(cat,spec)
    if isinstance(spec,dict) and spec.get('scope')=='folder':
        from fusion_local_folders import enqueue as enqueue_folder
        return enqueue_folder(cat,spec)
    required = {'origin', 'library', 'file_id', 'file_path', 'action', 'operation_id'}
    if not isinstance(spec, dict) or not required <= spec.keys() or spec['origin'] != ORIGIN:
        raise FileOperationError('invalid_request', '电脑文件请求无效')
    if spec['library'] != cat.config['currentLibrary'] or type(spec['file_id']) != int:
        raise FileOperationError('library_changed', '图库已经切换，请重新选择照片', 409)
    action = spec['action']
    if action not in ('rename', 'move', 'move_out', 'delete'):
        raise FileOperationError('invalid_operation', '电脑文件任务类型无效')
    identifier = str(uuid.UUID(spec['operation_id']))
    operation_id = 'desktop-file-' + identifier
    existing = read(cat, spec['library'], OWNER, operation_id)
    if existing:
        if json.loads(existing['request'])['native'] != spec:
            raise FileOperationError('operation_reused', '同一操作编号不能提交不同内容', 409)
        return spec['library'], existing
    photos = cat.photos(None, True, only_id=spec['file_id'])
    if len(photos) != 1 or not os.path.samefile(photos[0]['path'], spec['file_path']):
        raise FileOperationError('fusion_file_conflict', '原片编号、位置或图库已变化，请刷新后重试', 409)
    photo = photos[0]
    request = dict(operation_id=operation_id, photo_id=photo['uuid'], operation='move' if action == 'move_out' else action,
                   base=position(cat, photo), native=spec)
    if action == 'rename':
        request['name'] = valid_name(spec['name'])
    elif action == 'move':
        request.update(target_folder=token(cat, photo['library'], spec['target_folder_id']),
                       on_conflict='rename')
        with cat.db(photo['library']) as c:
            folder = c.execute('SELECT path FROM afolders WHERE id=?', (spec['target_folder_id'],)).fetchone()
        if not folder or not os.path.samefile(folder['path'], spec['target_path']):
            raise FileOperationError('invalid_target', '目标文件夹编号与路径不一致', 409)
    if action in ('move', 'move_out') and spec.get('policy') not in ('keep_both', 'replace'):
        raise FileOperationError('invalid_conflict_policy', '同名处理方式无效')
    if action == 'delete':
        request['permanent'] = True
    native_plan(cat, request)  # Validate without moving before reserving a receipt.
    fingerprint = hashlib.sha256(_json({k: v for k, v in request.items() if k != 'operation_id'}).encode()).hexdigest()
    now = int(time.time())
    with cat.state() as c:
        c.execute('INSERT OR IGNORE INTO operation_routes VALUES(?,?,?,?,?,?)',
                  (OWNER, operation_id, 'file', fingerprint, photo['library'], now))
        row = c.execute('SELECT * FROM operation_routes WHERE user_id=? AND operation_id=?', (OWNER, operation_id)).fetchone()
        if row['fingerprint'] != fingerprint or row['library'] != photo['library']:
            raise FileOperationError('operation_reused', '文件操作编号已被其他内容使用', 409)
    with cat.db(photo['library'], True) as c:
        c.execute('''INSERT OR IGNORE INTO fusion_file_operations(user_id,operation_id,fingerprint,kind,phase,desktop,request,created_at,updated_at)
                     VALUES(?,?,?,?,'queued',1,?,?,?)''',
                  (OWNER, operation_id, fingerprint, request['operation'], _json(request), now, now))
    return photo['library'], read(cat, photo['library'], OWNER, operation_id)


def perform(cat, spec, checkpoint=None):
    from fusion_file_execution import execute
    from fusion_file_coord import FileOperationBusy
    library, row = enqueue(cat, spec)
    try:
        row = execute(cat, library, OWNER, row['operation_id'], checkpoint)
    except FileOperationBusy as error:
        raise FileOperationError('native_file_pending', '文件任务已保存，正在等待扫描或其他整理结束；可在原片文件任务中查看进度', 409) from error
    value = public(cat, library, row)
    if row['phase'] != 'done':
        message = (json.loads(row['error']) if row['error'] else {}).get('message', '文件任务尚未完成，请在文件任务中检查')
        raise FileOperationError('native_file_incomplete', message, 409, value)
    plan = json.loads(row['plan']) if row['plan'] else None
    result = json.loads(row['result'])
    if spec.get('scope')=='copy':
        return dict(task=value,path=result['path'],file_id=result.get('file_id'),result=result)
    if spec.get('scope') in ('folder','folder_recycle'):
        return dict(task=value,path=result.get('path') or spec.get('folder_path'),folders=result.get('folders',0),result=result)
    source_ids = [r['id'] for r in plan['resources'] if r['id'] is not None and not r.get('retired')] if plan else []
    return dict(task=value, path=next((r['destination'] for r in plan['resources'] if not r.get('retired')), None) if plan else spec['file_path'],
                deleted_file_ids=source_ids if spec['action'] in ('delete', 'move_out') else [], result=result)


def recover(cat, checkpoint=None):
    from fusion_file_execution import execute
    from fusion_file_operations import _update
    from fusion_file_coord import FileOperationBusy
    from fusion_file_io import RecoveryRequired
    from fusion_native import NativeUnavailable
    results = []
    for library in cat.config['libraries']:
        if not Path(library['database']).is_file():
            continue
        with cat.db(library['id']) as c:
            rows = [dict(r) for r in c.execute("SELECT * FROM fusion_file_operations WHERE user_id=0 AND desktop=1 AND phase NOT IN ('failed','cancelled')")]
        for row in rows:
            if json.loads(row['request']).get('native', {}).get('origin') != ORIGIN:
                continue
            # Done receipts only clear their own leftover barrier.
            from fusion_file_execution import marker_owned
            if row['phase'] == 'done' and not marker_owned(cat, library['id'], row):
                continue
            try:
                results.append(execute(cat, library['id'], OWNER, row['operation_id'], checkpoint)['phase'])
            except (FileOperationBusy, NativeUnavailable):
                results.append('pending')
            except OSError:
                if row['plan'] or marker_owned(cat, library['id'], row):
                    _update(cat, library['id'], row, 'needs_attention', error=dict(
                        code='filesystem_unavailable', message='文件位置暂时不可用，已保留恢复记录，请恢复连接后重试'))
                    results.append('needs_attention')
                else:
                    results.append('pending')
            except RecoveryRequired as error:
                if row['plan'] or marker_owned(cat, library['id'], row):
                    _update(cat, library['id'], row, 'needs_attention', error=dict(code='recovery_required', message=str(error)))
                    results.append('needs_attention')
                else:
                    results.append('pending')
            except FileOperationError as error:
                state = 'needs_attention' if marker_owned(cat, library['id'], row) else 'cancelled'
                _update(cat, library['id'], row, state, error=dict(code=error.code, message=str(error)))
                results.append(state)
    return results


def batch(cat,specs,enqueue_only=False):
    if not isinstance(specs,list) or not 1<=len(specs)<=128:raise FileOperationError('invalid_batch','导入任务批次无效')
    library=specs[0].get('library')
    if library not in {v['id'] for v in cat.config['libraries']} or any(s.get('library')!=library or s.get('origin')!=ORIGIN or s.get('scope')!='copy' or s.get('action')!='import' for s in specs):
        raise FileOperationError('invalid_batch','导入任务图库或来源不一致')
    if len({s.get('operation_id') for s in specs})!=len(specs):raise FileOperationError('invalid_batch','导入任务编号重复')
    # A sealed native input intent pins its original library across UI changes.
    # These private payloads are never accepted by the public phone parser.
    current=Catalog({**cat.config,'currentLibrary':library})
    queued=[enqueue(current,s)[1] for s in specs]
    for spec,row in zip(specs,queued,strict=True):
        if row['phase']=='done' and spec.get('organize'):
            from fusion_organize import cleanup_intent
            cleanup_intent(current,spec)
    if enqueue_only:return [dict(phase=r['phase'],operation_id=r['operation_id']) for r in queued]
    return [perform(current,s) for s in specs]


def main():
    try:
        raw = sys.stdin.buffer.read(2 * 1024 * 1024 + 1)
        if len(raw) > 2 * 1024 * 1024:
            raise ValueError('request too large')
        data = json.loads(raw)
        cat = Catalog(data['config'])
        if 'batch_requests' in data:
            value=batch(cat,data['batch_requests'],bool(data.get('enqueue_only')))
        elif data.get('list_recycle'):
            from fusion_folder_recycle import list_groups
            value = list_groups(cat,data['library'])
        elif data.get('organize_cancel'):
            from fusion_organize import cancel
            value=cancel(cat,data['organize_cancel'],data['library'])
        else:
            value = recover(cat) if data.get('recover') else perform(cat, data['request'])
        result = dict(ok=True, value=value)
    except FileOperationError as error:
        result = dict(ok=False, error=str(error), code=error.code)
    except Exception:
        result = dict(ok=False, error='本地文件整理未完成，请检查原片位置与文件任务，未清除恢复记录')
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode('utf-8'))


if __name__ == '__main__':
    main()
