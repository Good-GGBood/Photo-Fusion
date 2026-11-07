"""Native directory transactions in the existing shared file-operation journal.

No second queue or catalog: routing, cancellation, lock, scan barrier and public
receipts are the same ones used by individual photos and granted phones.
"""
import hashlib
import contextlib
import json
import os
from pathlib import Path
import time
import uuid

import fusion_file_io as files
import fusion_folder_io as tree_io
from fusion_file_operations import _json, _update, actor_grant, library_config, read
from fusion_file_plan import FileOperationError, valid_name, token


def within(path, root):
    return Path(os.path.abspath(path)).is_relative_to(Path(os.path.abspath(root)))


def catalog_tree(cat, library, root, with_revisions=False, *, connection=None):
    with contextlib.nullcontext(connection) if connection is not None else cat.db(library) as c:
        if connection is None:c.execute('BEGIN DEFERRED')
        folders=[dict(r) for r in c.execute('SELECT id,album_id,name,path FROM afolders') if within(r['path'],root)]
        ids={r['id'] for r in folders}
        photos=[dict(r) for r in c.execute('''SELECT a.id,a.folder_id,a.name,a.file_type,a.width,a.height,
                    a.live_photo_video_id,i.token FROM afiles a LEFT JOIN fusion_file_incarnations i ON i.file_id=a.id''') if r['folder_id'] in ids]
        albums=[dict(r) for r in c.execute('SELECT id,path,file_types,small_image_filter,excluded_folders FROM albums')]
        if with_revisions:
            folders=[dict(r) for r in c.execute('SELECT * FROM afolders') if r['id'] in ids]
            versions={r[0]:r[1] for r in c.execute('SELECT file_id,value FROM fusion_photo_versions')}
            for photo in photos:photo['version']=versions.get(photo['id'],0)
        selected={r['id'] for r in photos}
        if any((r[0] in selected) != (r[1] in selected) for r in c.execute('SELECT id,live_photo_video_id FROM afiles WHERE live_photo_video_id IS NOT NULL')):
            raise FileOperationError('split_live_photo','目录内的实况资源仍关联其他目录的照片，未拆分它')
    return dict(folders=sorted(folders,key=lambda r:r['id']),photos=sorted(photos,key=lambda r:r['id']),
                albums=sorted(albums,key=lambda r:r['id']))


def protect(cat, path, copy_source=False):
    path=Path(path)
    if path==path.parent:raise FileOperationError('protected_root','不能移动或删除整个磁盘根目录')
    reserved=[cat.host_db,Path(cat.config['cachePath'])] if cat.config.get('cachePath') else [cat.host_db]
    reserved.extend(Path(v[k]) for v in cat.config['libraries'] for k in (('database',) if copy_source else ('database','uploadPath')))
    if any(within(p.resolve(),path.resolve()) for p in reserved):
        raise FileOperationError('protected_root','目录包含管理库、缓存或手机备份入口；请在相应设置中调整，未移动或删除它')


def _check_recycle_expected(c,spec,state,physical_root=None):
    expected=spec.get('expected_recycle_group_id')
    if not expected:return
    marker=c.execute('''SELECT r.group_id,g.root_identity FROM fusion_folder_recycle_roots r
        JOIN fusion_folder_recycle_groups g ON g.id=r.group_id WHERE r.root_id=? AND r.active=1''',(spec['folder_id'],)).fetchone()
    ids={f['id'] for f in state['folders']}
    normal=any(r['folder_id'] in ids and not r['trashed'] for r in c.execute('SELECT a.folder_id,COALESCE(p.trashed,0) AS trashed FROM afiles a LEFT JOIN fusion_photo_state p ON p.file_id=a.id'))
    if spec['action']!='delete' or not marker or marker[0]!=expected or normal or not tree_io.is_identity(physical_root or spec['folder_path'],json.loads(marker['root_identity'])):
        raise FileOperationError('recycle_changed','目录回收状态已变化，请刷新后重新确认',409)


def _build_legacy(cat, spec, checksums=False, copy_metadata=None):
    if spec['action']=='copy':
        from fusion_directory_copy import build
        return build(cat,spec,checksums,copy_metadata)
    library=spec['library'];source=Path(os.path.abspath(spec['folder_path']))
    protect(cat,source)
    state=catalog_tree(cat,library,source)
    selected=next((r for r in state['folders'] if r['id']==spec['folder_id'] and Path(r['path'])==source),None)
    if not selected:raise FileOperationError('folder_changed','目录编号、位置或图库已变化，请刷新后重试',409)
    from fusion_folder_recycle import active_ids
    with cat.db(library) as c:
        recycled=selected['id'] in active_ids(c)
        _check_recycle_expected(c,spec,state)
        if recycled and spec['action']!='delete':
            raise FileOperationError('folder_recycled','目录已在回收站，请先还原再移动或改名',409)
    original=tree_io.inventory(source,checksums)
    action=spec['action'];destination=None;target_album=None
    if action=='rename':
        destination=source.with_name(valid_name(spec['name']))
    elif action in ('move','move_out'):
        parent=Path(spec['target_path']).resolve(strict=True)
        if not parent.is_dir() or within(parent,source.resolve()) or parent==source.parent.resolve():
            raise FileOperationError('invalid_target','不能将文件夹移动到自身、子目录或原来的位置')
        if action=='move':
            with cat.db(library) as c:
                target=next((dict(r) for r in c.execute('SELECT id,album_id,path FROM afolders')
                             if r['id']==spec['target_folder_id'] and Path(r['path']).resolve()==parent),None)
            target_album=next((r for r in state['albums'] if r['id']==spec['target_album_id']),None)
            if not target or not target_album or target['album_id']!=target_album['id'] or not within(parent,Path(target_album['path']).resolve()):
                raise FileOperationError('invalid_target','目标目录与资料库编号不一致，未执行移动',409)
            with cat.db(library) as c:
                if target['id'] in active_ids(c):raise FileOperationError('folder_recycled','目标目录已在回收站，请先还原',409)
            excluded=json.loads(target_album['excluded_folders'] or '[]')
            if any(p in excluded for p in (parent/source.name).relative_to(Path(target_album['path']).resolve()).parts):
                raise FileOperationError('excluded_target','目标目录被资料库排除，未隐藏已入库照片')
            for photo in state['photos']:
                kind=photo['file_type']
                if kind in (1,2,3) and (not target_album['file_types'] & {1:1,2:2,3:4}[kind] or
                   kind!=2 and (target_album['small_image_filter'] or 0)>max(photo['width'] or 0,photo['height'] or 0)):
                    raise FileOperationError('excluded_target','目标资料库的筛选会隐藏照片或配套资源')
        else:
            for entry in cat.config['libraries']:
                with cat.db(entry['id']) as c:
                    if any(within(parent,Path(r[0]).resolve()) for r in c.execute('SELECT path FROM albums')):
                        raise FileOperationError('catalog_target','目标仍在图库中，请使用图库内移动以保留照片身份')
        for attempt in range(1000):
            destination=parent/(source.name+(f' ({attempt})' if attempt else ''))
            with cat.db(library) as c:
                indexed=any(Path(r[0])==destination for r in c.execute('SELECT path FROM afolders'))
            if spec['policy']=='replace' or not os.path.lexists(destination) and not indexed:break
        else:raise FileOperationError('no_free_name','未找到可用的目录名称')
    elif action!='delete':raise FileOperationError('invalid_operation','目录任务类型无效')
    retired=None;retired_state=None
    if destination:
        protect(cat,destination)
        if within(source,destination) and source!=destination:
            raise FileOperationError('invalid_target','目标不能是原目录的父目录')
        if action=='rename':
            # Reuse the native one-root-per-tree invariant. Root names may
            # change, but must never create overlapping registered libraries.
            for album in state['albums']:
                if not within(album['path'],source):continue
                new_root=destination/Path(album['path']).relative_to(source)
                if any(not within(other['path'],source) and
                       (within(new_root,other['path']) or within(other['path'],new_root)) for other in state['albums']):
                    raise FileOperationError('overlapping_roots','新根目录与其他资料库重叠，未执行改名')
        exists=os.path.lexists(destination)
        same=exists and os.path.samefile(source,destination)
        if exists and not same:
            if action=='rename' or spec.get('policy')!='replace':raise FileExistsError(destination)
            if not destination.is_dir():raise FileOperationError('target_is_file','目标名称属于文件，请选择其他目录名称')
            retired=tree_io.inventory(destination,checksums)
        if not same:
            retired_state=catalog_tree(cat,library,destination)
            if not retired and retired_state['folders'] and spec.get('policy')!='replace':raise FileExistsError(destination)
    base=dict(name=source.name,root=tree_io.identity(source),
              catalog_sha256=hashlib.sha256(_json(state).encode()).hexdigest(),
              shape_sha256=hashlib.sha256(_json(tree_io.signature(original)).encode()).hexdigest())
    return dict(library=library,scope='folder',source=str(source),destination=str(destination) if destination else None,
                action=action,original=original,catalog=state,retired=retired,retired_catalog=retired_state,
                target_album=target_album,base=base,unchanged=destination is not None and str(destination)==str(source))


def _build(cat,spec,checksums=False,copy_metadata=None,snapshot_version=3):
    plan=_build_legacy(cat,spec,checksums,copy_metadata)
    if snapshot_version==1:return plan
    if snapshot_version!=3:raise FileOperationError('folder_snapshot_version','目录任务校验版本不可用，未执行文件操作',409)
    from fusion_folder_snapshot import bind
    return bind(cat,plan)


def enqueue(cat, spec):
    from fusion_local_files import ORIGIN,OWNER
    required={'origin','scope','library','folder_path','folder_id','action','operation_id'}
    if not isinstance(spec,dict) or not required<=spec.keys() or spec['origin']!=ORIGIN or spec['scope']!='folder':
        raise FileOperationError('invalid_request','电脑目录任务请求无效')
    if spec['library']!=cat.config['currentLibrary'] or type(spec['folder_id'])!=int:
        raise FileOperationError('library_changed','图库已切换，请重新选择文件夹',409)
    if spec['action'] in ('move','move_out','copy') and spec.get('policy') not in ('keep_both','replace'):
        raise FileOperationError('invalid_conflict_policy','同名处理方式无效')
    spec=dict(spec,folder_path=os.path.abspath(spec['folder_path']))
    operation_id='desktop-folder-'+str(uuid.UUID(spec['operation_id']))
    existing=read(cat,spec['library'],OWNER,operation_id)
    if existing:
        if json.loads(existing['request'])['native']!=spec:raise FileOperationError('operation_reused','同一目录任务编号不能提交不同内容',409)
        return spec['library'],existing
    metadata=None
    if spec['action']=='copy':
        from fusion_directory_copy import manifest
        metadata=manifest(cat,spec)
    preview=_build(cat,spec,copy_metadata=metadata)
    request=dict(operation_id=operation_id,operation='move' if spec['action']=='move_out' else spec['action'],
                 base=preview['base'],native=spec)
    if spec['action']=='copy':request['copy_metadata']=metadata
    fingerprint=hashlib.sha256(_json({k:v for k,v in request.items() if k!='operation_id'}).encode()).hexdigest();now=int(time.time())
    with cat.state() as c:
        c.execute('INSERT OR IGNORE INTO operation_routes VALUES(?,?,?,?,?,?)',(OWNER,operation_id,'file',fingerprint,spec['library'],now))
        route=c.execute('SELECT * FROM operation_routes WHERE user_id=? AND operation_id=?',(OWNER,operation_id)).fetchone()
        if route['kind']!='file' or route['fingerprint']!=fingerprint or route['library']!=spec['library']:
            raise FileOperationError('operation_reused','目录任务编号已经使用',409)
    with cat.db(spec['library'],True) as c:
        c.execute('''INSERT OR IGNORE INTO fusion_file_operations(user_id,operation_id,fingerprint,kind,phase,desktop,request,created_at,updated_at)
                     VALUES(?,?,?,?,'queued',1,?,?,?)''',(OWNER,operation_id,fingerprint,request['operation'],_json(request),now,now))
    return spec['library'],read(cat,spec['library'],OWNER,operation_id)


def _save_owner(cat,library,row,relative,owner,kind):
    with cat.db(library,True) as c:
        c.execute('INSERT OR REPLACE INTO fusion_folder_owners(job_id,relative_path,identity,kind) VALUES(?,?,?,?)',
                  (row['id'],relative,_json(owner),kind))


def _owners(cat,library,row):
    with cat.db(library) as c:
        return {r['relative_path']:json.loads(r['identity']) for r in c.execute('SELECT * FROM fusion_folder_owners WHERE job_id=?',(row['id'],))}


def _prepare(cat,library,row,checkpoint):
    from fusion_file_execution import _write_marker
    request=json.loads(row['request']);version=request['base'].get('snapshot_version',1)
    plan=_build(cat,request['native'],True,request.get('copy_metadata'),version)
    if _json(plan['base'])!=_json(request['base']):raise FileOperationError('folder_changed','目录内容或管理库已变化，请刷新后重试',409)
    if version==1 and (plan['action'] in ('delete','move_out') or plan['retired'] or plan['retired_catalog'] and (plan['retired_catalog']['folders'] or plan['retired_catalog']['photos'])):
        # Old requests never captured the metadata they would retire. Recover
        # their files, but do not silently accept a newer target as old consent.
        raise FileOperationError('folder_snapshot_upgrade','旧目录任务缺少待移除内容的版本，请保留原片并重新提交此操作',409)
    if plan['unchanged']:
        _update(cat,library,row,'done',result=dict(unchanged=True,path=plan['source'],folders=0));return None
    source=Path(plan['source']);destination=Path(plan['destination']) if plan['destination'] else None
    key=uuid.uuid5(uuid.NAMESPACE_URL,library+':'+row['operation_id']).hex
    plan.update(key=key,temporary=str((destination.parent if destination else source.parent)/('.photofusion-'+key+'.folder')),
                parked=str(source.parent/('.photofusion-'+key+'.folder-cleanup')),
                backup=str((destination.parent if destination else source.parent)/('.photofusion-'+key+'.folder-backup')),
                mode='delete' if plan['action']=='delete' else 'copy' if plan['action']=='copy' else 'move' if plan['base']['root']['device']==files.stat_key(destination.parent)['device'] else 'copy')
    if any(os.path.lexists(plan[k]) for k in ('temporary','parked','backup')):raise FileExistsError('目录暂存位置已被占用')
    _update(cat,library,row,'prepared',plan=plan);checkpoint('prepared');_write_marker(cat,library,row);checkpoint('marked')
    return plan


def _check(cat,library,row):
    from fusion_file_execution import _cancel_check
    _cancel_check(cat,library,row)


def _stage(cat,library,row,plan,checkpoint):
    _check(cat,library,row)
    if plan.get('catalog_version')==3:
        from fusion_folder_snapshot import check_parent
        check_parent(plan)
    if plan['action']=='copy':
        from fusion_directory_copy import check_parent
        check_parent(plan)
    if plan['mode']=='copy':
        tree_io.copy(plan['source'],plan['temporary'],plan['original'],
            lambda rel,owner,kind:_save_owner(cat,library,row,rel,owner,kind),checkpoint,lambda:_check(cat,library,row))
    if not tree_io.matches(plan['source'],plan['original']):raise files.FileChanged('原目录内容已变化，未继续旧计划')
    _update(cat,library,row,'moving');checkpoint('moving')
    if plan['retired']:
        if not tree_io.matches(plan['destination'],plan['retired']):raise files.FileChanged('同名目标目录已变化，未替换它')
        tree_io.rename(plan['destination'],plan['backup']);checkpoint('target_parked')
    if plan['mode'] in ('move','delete'):
        tree_io.rename(plan['source'],plan['temporary']);checkpoint('source_parked')
    _check(cat,library,row)
    if plan['mode']!='delete':
        if plan['action']=='copy':check_parent(plan)
        tree_io.rename(plan['temporary'],plan['destination']);checkpoint('published')


def _new_album(folder,plan):
    if plan['action']=='rename':return folder['album_id']
    return plan['target_album']['id']


def _commit(cat,library,row,plan,checkpoint):
    if plan['action']=='copy':
        from fusion_directory_copy import commit
        return commit(cat,library,row,plan,checkpoint)
    from fusion_file_execution import _preserve_thumbnails
    _check(cat,library,row)
    actual=plan['temporary'] if plan['mode']=='delete' else plan['destination']
    if not tree_io.matches(actual,plan['original'],plan['mode']!='copy'):
        raise files.FileChanged('移动后的目录已变化，管理库未采用旧计划')
    if plan['mode']=='copy' and not tree_io.matches(plan['source'],plan['original']):raise files.FileChanged('原目录在复制后变化，未提交移动')
    removing=plan['action'] in ('move_out','delete')
    folders={f['id']:f for f in plan['catalog']['folders']}
    if not removing:
        groups={}
        for photo in plan['catalog']['photos']:
            folder=folders[photo['folder_id']];target=_new_album(folder,plan)
            groups.setdefault(target,[]).append(dict(id=photo['id'],album_id=folder['album_id']))
        for album,resources in groups.items():_preserve_thumbnails(cat,library,dict(operation='move',album_id=album,resources=resources))
    with cat.db(library,True) as c:
        c.execute('BEGIN IMMEDIATE')
        _check_recycle_expected(c,json.loads(row['request'])['native'],plan['catalog'],actual)
        if plan.get('catalog_version')==3:
            from fusion_folder_snapshot import verify
            verify(cat,library,plan,c)
        else:
            if _json(catalog_tree(cat,library,plan['source'],connection=c))!=_json(plan['catalog']):raise FileOperationError('folder_changed','目录管理记录已变化，正在恢复原位置',409)
            if plan['retired_catalog'] and _json(catalog_tree(cat,library,plan['destination'],connection=c))!=_json(plan['retired_catalog']):
                raise FileOperationError('folder_changed','同名目标的管理记录已变化，正在恢复原位置',409)
        if c.execute('SELECT cancel_requested FROM fusion_file_operations WHERE id=?',(row['id'],)).fetchone()[0]:
            from fusion_file_execution import OperationCancelled
            raise OperationCancelled('目录任务已取消')
        for old in ([plan['retired_catalog']] if plan['retired_catalog'] else [])+([plan['catalog']] if removing else []):
            for p in old['photos']:c.execute('DELETE FROM afiles WHERE id=?',(p['id'],))
            for f in old['folders']:c.execute('DELETE FROM afolders WHERE id=?',(f['id'],))
            # Native Album entries are configured roots. Keep an emptied or
            # unavailable source root configured until library management
            # explicitly removes it; moving a folder must not erase settings.
        if not removing:
            for album in plan['catalog']['albums']:
                if plan['action']=='rename' and within(album['path'],plan['source']):
                    c.execute('UPDATE albums SET path=? WHERE id=?',(str(Path(plan['destination'])/Path(album['path']).relative_to(plan['source'])),album['id']))
            for folder in plan['catalog']['folders']:
                target=Path(plan['destination'])/Path(folder['path']).relative_to(plan['source'])
                inode=tree_io.identity(target)['inode']&0xffffffffffffffff
                if inode>=1<<63:inode-=1<<64
                c.execute('UPDATE afolders SET path=?,name=?,album_id=?,inode=? WHERE id=?',
                          (str(target),target.name,_new_album(folder,plan),inode,folder['id']))
                c.execute('UPDATE fusion_folder_recycle_groups SET root_identity=? WHERE root_id=?',(_json(tree_io.identity(target)),folder['id']))
            # Existing native photo-version triggers invalidate phone details
            # while preserving every photo/folder ID, tag, person and vector.
            for photo in plan['catalog']['photos']:c.execute('UPDATE afiles SET folder_id=folder_id WHERE id=?',(photo['id'],))
        result=dict(path=plan['destination'],folders=len(plan['catalog']['folders']),resources=len(plan['original']['files']),
                    deleted=removing,folder_operation=True,warnings=[])
        c.execute("UPDATE fusion_file_operations SET phase='committed',result=?,updated_at=? WHERE id=?",(_json(result),int(time.time()),row['id']))
    checkpoint('committed');cat.changed()


def _finish(cat,library,row,plan,checkpoint):
    from fusion_file_execution import _clear_marker
    warnings=[]
    if plan['mode']=='delete':tree_io.delete_remaining(plan['temporary'],plan['original'],plan['key'],checkpoint)
    else:
        if not tree_io.matches(plan['destination'],plan['original'],plan['mode']=='move'):
            raise files.RecoveryRequired('新目录已变化或缺失，已保留所有可恢复内容')
        if plan['mode']=='copy' and plan['action']!='copy':
            if os.path.lexists(plan['parked']):
                if not tree_io.is_identity(plan['parked'],plan['base']['root']):raise files.RecoveryRequired('原目录清理位置已被替换，未删除它')
            elif os.path.lexists(plan['source']):
                if tree_io.matches(plan['source'],plan['original']):
                    tree_io.rename(plan['source'],plan['parked']);checkpoint('cleanup_parked')
                else:warnings.append('原位置出现新内容，已保留原目录；移动的照片仍在新目录')
            if os.path.lexists(plan['parked']):tree_io.delete_remaining(plan['parked'],plan['original'],plan['key'],checkpoint)
    if plan['retired']:tree_io.delete_remaining(plan['backup'],plan['retired'],plan['key']+'r',checkpoint)
    current=read(cat,library,row['user_id'],row['operation_id']);result=json.loads(current['result']);result['warnings']=warnings
    _update(cat,library,row,'done',result=result,error=None);checkpoint('done_recorded');_clear_marker(cat,library,row)
    if plan['action']=='copy':
        from fusion_directory_copy import cleanup_input
        cleanup_input(plan)
    cat.changed();checkpoint('done')


def _rollback(cat,library,row,plan,checkpoint):
    from fusion_file_execution import _clear_marker
    if plan['mode'] in ('move','delete'):
        tree_io.restore(plan['source'],[plan['source'],plan['temporary'],plan['destination']],plan['base']['root'])
    else:
        owners=_owners(cat,library,row)
        if plan['destination'] and os.path.lexists(plan['destination']) and '.' in owners and tree_io.is_identity(plan['destination'],owners['.']):
            if not tree_io.matches(plan['destination'],plan['original'],False):raise files.RecoveryRequired('目标副本已有新内容，原目录和目标均保留')
            tree_io.purge_copy(plan['destination'],owners)
        tree_io.purge_copy(plan['temporary'],owners)
    checkpoint('source_restored')
    if plan['retired']:tree_io.restore(plan['destination'],[plan['destination'],plan['backup']],plan['retired']['directories']['.'])
    checkpoint('target_restored');_clear_marker(cat,library,row)
    with cat.db(library,True) as c:c.execute('DELETE FROM fusion_folder_owners WHERE job_id=?',(row['id'],))


def execute_locked(cat,library,row,checkpoint):
    from fusion_file_execution import _error,marker_path,marker_owned,_clear_marker,OperationCancelled
    actor_grant(cat,library,row)
    if not row['desktop'] or row['user_id']!=0:raise FileOperationError('invalid_native_plan','目录任务来源无效',403)
    if row['phase']=='done':
        if marker_owned(cat,library,row):_clear_marker(cat,library,row)
        if json.loads(row['request'])['native']['action']=='copy':
            from fusion_directory_copy import cleanup_input
            cleanup_input(json.loads(row['request']))
        return row
    if row['phase'] in ('failed','cancelled'):return row
    if row['phase'] in ('prepared','moving','committed','needs_attention','recovering'):
        if not row['plan']:raise files.RecoveryRequired('目录恢复记录不完整，未猜测原片位置')
        plan=json.loads(row['plan'])
        if plan['library']!=library or plan['source']!=json.loads(row['request'])['native']['folder_path']:
            raise FileOperationError('untrusted_recovery','目录恢复范围无效',403)
        if row['result'] is not None:_finish(cat,library,row,plan,checkpoint)
        else:
            _rollback(cat,library,row,plan,checkpoint)
            _update(cat,library,row,'cancelled' if row['cancel_requested'] else 'queued',plan=None,error=None)
        row=read(cat,library,row['user_id'],row['operation_id'])
    if row['phase']!='queued':return row
    if marker_path(cat,library).exists():raise files.RecoveryRequired('另一个文件任务尚未恢复，未移动目录')
    try:
        _check(cat,library,row);plan=_prepare(cat,library,row,checkpoint)
        if plan is None:return read(cat,library,row['user_id'],row['operation_id'])
        _stage(cat,library,row,plan,checkpoint);_commit(cat,library,row,plan,checkpoint);_finish(cat,library,row,plan,checkpoint)
    except Exception as error:
        current=read(cat,library,row['user_id'],row['operation_id']);details=_error(error)
        if current['plan']:
            try:
                plan=json.loads(current['plan'])
                if current['result'] is not None:_finish(cat,library,current,plan,checkpoint);return read(cat,library,row['user_id'],row['operation_id'])
                _rollback(cat,library,current,plan,checkpoint)
            except Exception as recovery_error:
                details['recovery_message']=_error(recovery_error)['message'];_update(cat,library,current,'needs_attention',error=details)
                return read(cat,library,row['user_id'],row['operation_id'])
        _update(cat,library,row,'cancelled' if isinstance(error,OperationCancelled) else 'failed',error=details)
    return read(cat,library,row['user_id'],row['operation_id'])
