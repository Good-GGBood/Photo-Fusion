"""Desktop folder recycle over the shared native journal and photo trash state.

Retains originals and native metadata, following LibrePhotos' mark/restore
semantics (MIT); only an explicit permanent operation may remove originals.
"""
import hashlib
import json
import os
from pathlib import Path
import time
import uuid

from fusion_file_operations import _json, _update, read
from fusion_file_plan import FileOperationError
from fusion_local_folders import catalog_tree, protect
import fusion_folder_io as trees


def active_ids(c):
    return {r[0] for r in c.execute('''SELECT s.folder_id FROM fusion_folder_recycle_scopes s
        JOIN fusion_folder_recycle_roots r ON r.group_id=s.group_id WHERE r.active=1''')}


def _root(cat, library, identifier):
    with cat.db(library) as c:
        row = c.execute('SELECT * FROM afolders WHERE id=?', (identifier,)).fetchone()
    if not row or not Path(row['path']).is_dir():
        raise FileOperationError('missing_folder', '原目录不在原位置，请先重新连接磁盘', 409)
    # Reject linked/replaced roots without walking or hashing the whole library.
    identity = trees.identity(row['path'])
    if not trees.is_identity(row['path'], identity):
        raise FileOperationError('changed_folder', '原目录为链接或已被替换，未更改回收状态', 409)
    return dict(row), identity


def _snapshot(cat, spec):
    library = spec['library']
    if spec['action'] == 'restore':
        with cat.db(library) as c:
            group = c.execute('SELECT * FROM fusion_folder_recycle_groups WHERE id=?', (spec['group_id'],)).fetchone()
        if not group or group['root_id'] is None:
            raise FileOperationError('missing_group', '目录回收记录已不存在', 409)
        if group['restored_at'] is not None:
            return dict(name=Path(group['original_path']).name, restored=True)
        root, identity = _root(cat, library, group['root_id'])
        if _json(identity) != group['root_identity']:
            raise FileOperationError('changed_folder', '原目录身份已变化，未将旧回收记录应用到新目录', 409)
        return dict(name=root['name'], root=identity, group_id=group['id'], root_id=root['id'])
    root, identity = _root(cat, library, spec['folder_id'])
    if os.path.normcase(os.path.abspath(spec['folder_path'])) != os.path.normcase(root['path']):
        raise FileOperationError('changed_folder', '目录编号与路径已变化，请刷新后重试', 409)
    protect(cat, root['path'])
    state = catalog_tree(cat, library, root['path'])
    # Capture native identity/containment, not unrelated edits to tags or flags.
    shape = dict(folders=state['folders'], photos=[{k:p[k] for k in ('id','folder_id','name','token')} for p in state['photos']])
    return dict(name=root['name'], root=identity, root_id=root['id'],
                catalog_sha256=hashlib.sha256(_json(shape).encode()).hexdigest())


def enqueue(cat, spec):
    from fusion_local_files import ORIGIN, OWNER
    required = {'origin','scope','library','action','operation_id'}
    if not isinstance(spec, dict) or not required <= spec.keys() or spec['origin'] != ORIGIN or spec['scope'] != 'folder_recycle':
        raise FileOperationError('invalid_request', '本地目录回收请求无效')
    if spec['library'] != cat.config['currentLibrary']:
        raise FileOperationError('library_changed', '图库已切换，请重新选择目录', 409)
    if spec['action'] == 'trash':
        if type(spec.get('folder_id')) is not int or not isinstance(spec.get('folder_path'),str):
            raise FileOperationError('invalid_request', '请选择图库中的目录')
    elif spec['action'] == 'restore':
        try: uuid.UUID(spec['group_id'])
        except (KeyError,ValueError,TypeError,AttributeError): raise FileOperationError('invalid_group', '目录回收编号无效')
    else: raise FileOperationError('invalid_operation', '目录回收操作无效')
    operation_id = 'desktop-folder-recycle-' + str(uuid.UUID(spec['operation_id']))
    old = read(cat, spec['library'], OWNER, operation_id)
    if old:
        if json.loads(old['request'])['native'] != spec:
            raise FileOperationError('operation_reused', '相同任务编号不能提交不同内容', 409)
        return spec['library'], old
    request = dict(operation_id=operation_id, operation=spec['action']+'_folder', base=_snapshot(cat,spec), native=spec)
    fingerprint = hashlib.sha256(_json({k:v for k,v in request.items() if k!='operation_id'}).encode()).hexdigest()
    now = int(time.time())
    with cat.state() as c:
        c.execute('INSERT OR IGNORE INTO operation_routes VALUES(?,?,?,?,?,?)', (OWNER,operation_id,'file',fingerprint,spec['library'],now))
        route = c.execute('SELECT * FROM operation_routes WHERE user_id=? AND operation_id=?', (OWNER,operation_id)).fetchone()
        if route['kind']!='file' or route['library']!=spec['library'] or route['fingerprint']!=fingerprint:
            raise FileOperationError('operation_reused', '目录回收任务编号已被使用', 409)
    with cat.db(spec['library'],True) as c:
        c.execute('''INSERT OR IGNORE INTO fusion_file_operations(user_id,operation_id,fingerprint,kind,phase,desktop,request,created_at,updated_at)
          VALUES(?,?,?,?,'queued',1,?,?,?)''', (OWNER,operation_id,fingerprint,request['operation'],_json(request),now,now))
    return spec['library'],read(cat,spec['library'],OWNER,operation_id)


def execute_locked(cat, library, row, checkpoint):
    from fusion_file_execution import marker_path, OperationCancelled, _error
    from fusion_file_coord import FileOperationBusy
    if row['phase'] in ('done','failed','cancelled'): return row
    if marker_path(cat,library).exists(): raise FileOperationBusy('其他原片文件任务仍在恢复，目录回收已排队')
    request = json.loads(row['request']); spec = request['native']
    try:
        if row['user_id']!=0 or not row['desktop']:
            raise FileOperationError('invalid_origin','目录回收仅接受本机确认',403)
        current = _snapshot(cat,spec)
        if current != request['base']:
            raise FileOperationError('changed_folder','目录或回收记录已经变化，请刷新后重试',409)
        with cat.db(library,True) as c:
            c.execute('BEGIN IMMEDIATE')
            if c.execute('SELECT cancel_requested FROM fusion_file_operations WHERE id=?',(row['id'],)).fetchone()[0]:
                raise OperationCancelled('目录回收任务已取消')
            checkpoint('recycle_begin')
            result = _trash(cat,c,spec,current,row,checkpoint) if spec['action']=='trash' else _restore(c,spec,checkpoint)
            c.execute("UPDATE fusion_file_operations SET phase='done',result=?,updated_at=? WHERE id=?",(_json(result),int(time.time()),row['id']))
            checkpoint('recycle_before_commit')
        checkpoint('recycle_committed'); cat.changed()
    except Exception as error:
        # A receipt committed before a lost response is the final authority.
        current_row=read(cat,library,row['user_id'],row['operation_id'])
        if current_row['phase']!='done':
            _update(cat,library,row,'cancelled' if isinstance(error,OperationCancelled) else 'failed',error=_error(error))
    return read(cat,library,row['user_id'],row['operation_id'])


def _trash(cat,c,spec,base,row,checkpoint):
    root=c.execute('SELECT * FROM afolders WHERE id=?',(base['root_id'],)).fetchone()
    existing=c.execute('SELECT group_id FROM fusion_folder_recycle_roots WHERE root_id=? AND active=1',(root['id'],)).fetchone()
    if existing:return dict(path=root['path'],folders=0,group_id=existing[0],unchanged=True)
    if root['id'] in active_ids(c):
        raise FileOperationError('parent_recycled','父目录已在回收站，请先还原父目录',409)
    state=catalog_tree(cat,spec['library'],root['path'])
    group=str(uuid.uuid5(uuid.NAMESPACE_URL,spec['library']+':'+row['operation_id']))
    c.execute('INSERT INTO fusion_folder_recycle_groups VALUES(?,?,?,?,?,NULL)',(group,root['id'],_json(base['root']),root['path'],time.time_ns()))
    c.execute('INSERT INTO fusion_folder_recycle_roots VALUES(?,?,0) ON CONFLICT(root_id) DO UPDATE SET group_id=excluded.group_id,active=0',(root['id'],group))
    c.executemany('INSERT INTO fusion_folder_recycle_scopes VALUES(?,?)',[(group,f['id']) for f in state['folders']])
    checkpoint('recycle_group')
    changed=0
    for photo in state['photos']:
        old=c.execute('SELECT trashed FROM fusion_photo_state WHERE file_id=?',(photo['id'],)).fetchone()
        was=bool(old[0]) if old else False
        c.execute('INSERT OR IGNORE INTO fusion_photo_state(file_id) VALUES(?)',(photo['id'],))
        if not was:
            c.execute('UPDATE fusion_photo_state SET trashed=1,trashed_at=? WHERE file_id=?',(int(time.time()),photo['id']));changed+=1
        revision=c.execute('SELECT value FROM fusion_trash_revisions WHERE file_id=?',(photo['id'],)).fetchone()[0]
        c.execute('INSERT INTO fusion_folder_recycle_members VALUES(?,?,?,?,?)',(group,photo['id'],photo['token'],int(was),revision))
        if c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='duplicate_group_items'").fetchone():
            c.execute('DELETE FROM duplicate_group_items WHERE file_id=?',(photo['id'],))
        checkpoint('recycle_photo')
    c.execute('UPDATE fusion_folder_recycle_roots SET active=1 WHERE root_id=?',(root['id'],))
    return dict(path=root['path'],folders=len(state['folders']),group_id=group,photos=changed,retained_photos=len(state['photos'])-changed)


def _eligible(c,group):
    return c.execute('''SELECT m.file_id FROM fusion_folder_recycle_members m
      JOIN fusion_file_incarnations i ON i.file_id=m.file_id AND i.token=m.incarnation
      JOIN fusion_photo_state p ON p.file_id=m.file_id JOIN fusion_trash_revisions v ON v.file_id=m.file_id
      WHERE m.group_id=? AND m.was_trashed=0 AND p.trashed=1 AND v.value=m.expected_revision''',(group,)).fetchall()


def _restore(c,spec,checkpoint):
    group=c.execute('SELECT * FROM fusion_folder_recycle_groups WHERE id=?',(spec['group_id'],)).fetchone()
    if group['restored_at'] is not None:return dict(path=group['original_path'],folders=0,unchanged=True,photos=0)
    root=c.execute('SELECT * FROM afolders WHERE id=?',(group['root_id'],)).fetchone()
    eligible=_eligible(c,group['id'])
    # Never clear flags while owned originals are unavailable.
    for photo in eligible:
        path=c.execute('SELECT f.path,a.name FROM afiles a JOIN afolders f ON f.id=a.folder_id WHERE a.id=?',(photo[0],)).fetchone()
        if not (Path(path[0])/path[1]).is_file():raise FileOperationError('missing_original','部分原片不在原位置，未还原目录，请先重新连接磁盘',409)
    for photo in eligible:
        c.execute('UPDATE fusion_photo_state SET trashed=0,trashed_at=NULL WHERE file_id=?',(photo[0],));checkpoint('recycle_photo')
    marker=c.execute('SELECT active FROM fusion_folder_recycle_roots WHERE root_id=? AND group_id=?',(root['id'],group['id'])).fetchone()
    if eligible or marker and marker[0]:
        c.execute('''UPDATE fusion_folder_recycle_roots SET active=0 WHERE active=1 AND group_id IN
          (SELECT group_id FROM fusion_folder_recycle_scopes WHERE folder_id=?)''',(root['id'],))
    c.execute('UPDATE fusion_folder_recycle_groups SET restored_at=? WHERE id=?',(time.time_ns(),group['id']))
    return dict(path=root['path'],folders=1,group_id=group['id'],photos=len(eligible))


def list_groups(cat,library):
    if library != cat.config['currentLibrary']:raise FileOperationError('library_changed','图库已切换，请刷新',409)
    values=[]
    with cat.db(library) as c:
        for group in c.execute('''SELECT g.*,f.path,r.active,r.group_id AS current_group FROM fusion_folder_recycle_groups g
          LEFT JOIN afolders f ON f.id=g.root_id LEFT JOIN fusion_folder_recycle_roots r ON r.root_id=g.root_id
          WHERE g.restored_at IS NULL ORDER BY g.created_at DESC''').fetchall():
            active=group['current_group']==group['id'] and bool(group['active'])
            eligible=len(_eligible(c,group['id']))
            if not active and not eligible:continue
            path=group['path'] or group['original_path']
            available=group['root_id'] is not None and trees.is_identity(path,json.loads(group['root_identity']))
            values.append(dict(id=group['id'],folder_id=group['root_id'],path=path,name=Path(path).name,
                active=active,restorable_photos=eligible,available=available))
            if len(values)==100:break
    return values
