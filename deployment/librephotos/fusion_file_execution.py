"""Recoverable grouped file IO against native Photo Fusion rows.

Only plans belonging to this host's trusted operation route may run. The disk
plan is durable before the first original moves; the native path/name changes
and committed receipt share one SQLite transaction. Recovery never replaces a
file which appeared at either location.
"""
import json
import os
from pathlib import Path
import re
import sqlite3
import time
import uuid

import fusion_file_io as files
from fusion_file_coord import exclusive
from fusion_file_plan import FileOperationError, plan as make_plan
from fusion_file_operations import actor_grant, library_config, read, trusted_route, _update, _json


class OperationCancelled(Exception):
    pass


def marker_path(cat, library):
    return Path(library_config(cat,library)['database']+'.fileops.pending')


def _name_keys(cat, resources):
    names=[item['new_name'] for item in resources if item['id'] is not None or item.get('metadata') is not None]
    # Exact ASCII subset of the existing native natural_sort_key. CJK names go
    # through that same native pinyin implementation, not another dictionary.
    if all(name.isascii() for name in names):
        return {name:re.sub(r'[0-9]+',lambda digits:digits[0].zfill(10),name.lower()) for name in names}
    from fusion_native import call,NativeUnavailable
    value=call(cat.config,'file_name_keys',dict(names=names));keys=value.get('keys')
    if not isinstance(keys,list) or len(keys)!=len(names) or any(not isinstance(key,str) for key in keys):
        raise NativeUnavailable('电脑文件名排序服务返回了无效内容')
    return dict(zip(names,keys,strict=True))


def _write_marker(cat, library, row):
    path=marker_path(cat,library)
    with path.open('x',encoding='utf-8') as stream:
        stream.write(_json(dict(user_id=row['user_id'],operation_id=row['operation_id'])))
        stream.flush();os.fsync(stream.fileno())


def _clear_marker(cat, library, row):
    path=marker_path(cat,library)
    if not path.exists():return
    try:value=json.loads(path.read_text(encoding='utf-8'))
    except (OSError,ValueError):
        # A process can stop while writing the tiny marker. Only clear it
        # after the caller has proved the native paths consistent for the one
        # active journal; never let a new queued request clear an unknown flag.
        with cat.db(library) as c:
            active=c.execute("SELECT id FROM fusion_file_operations WHERE phase IN ('prepared','moving','committed','needs_attention','recovering')").fetchall()
        if len(active)!=1 or active[0][0]!=row['id']:raise files.RecoveryRequired('恢复标记损坏，请检查文件任务')
    else:
        if value!=dict(user_id=row['user_id'],operation_id=row['operation_id']):
            raise files.RecoveryRequired('其他文件任务仍在恢复，未覆盖标记')
    files.unlink(path)


def marker_owned(cat, library, row):
    try:
        return json.loads(marker_path(cat,library).read_text(encoding='utf-8'))==dict(user_id=row['user_id'],operation_id=row['operation_id'])
    except (OSError,ValueError):return False


def _persist_plan(cat, library, row, plan, phase='prepared'):
    _update(cat,library,row,phase,plan=plan)


def _check_rows(connection, plan):
    if plan.get('copy_catalog'):
        from fusion_copy_files import check_rows
        return check_rows(connection,plan)
    for item in plan['resources']:
        if item['id'] is None:continue
        current=connection.execute('SELECT name,folder_id FROM afiles WHERE id=?',(item['id'],)).fetchone()
        if not current or current['name']!=item['name'] or current['folder_id']!=item['folder_id']:
            raise FileOperationError('fusion_file_conflict','电脑上的照片位置已变化，未采用旧文件计划',409)
    incarnation=connection.execute('SELECT token FROM fusion_file_incarnations WHERE file_id=?',(plan['photo_id'],)).fetchone()
    state=connection.execute('SELECT trashed FROM fusion_photo_state WHERE file_id=?',(plan['photo_id'],)).fetchone()
    if not incarnation or incarnation[0]!=plan['base']['incarnation'] or bool(state[0] if state else False)!=plan['base']['trashed']:
        raise FileOperationError('fusion_file_conflict','照片身份或回收状态已变化，未采用旧文件计划',409)


def _prepare(cat, library, row, checkpoint):
    grant=actor_grant(cat,library,row);request=json.loads(row['request'])
    if 'native' in request:
        if not row['desktop'] or row['user_id'] != 0:
            raise FileOperationError('invalid_native_plan','电脑本地文件任务来源无效',403)
        if request['native'].get('scope')=='copy':
            from fusion_copy_files import make_plan as make_copy_plan
            plan=make_copy_plan(cat,request)
        else:
            from fusion_local_files import native_plan
            plan=native_plan(cat,request)
    else:
        plan=make_plan(cat,grant,request)
    if plan.get('skipped') or plan.get('unchanged'):
        result=dict(plan['result'],skipped=True) if plan.get('copy_catalog') else dict(skipped=bool(plan.get('skipped')),unchanged=bool(plan.get('unchanged')),position=plan.get('position') or plan.get('result'))
        _update(cat,library,row,'done',result=result)
        if request.get('native',{}).get('organize'):
            from fusion_organize import cleanup_intent
            cleanup_intent(cat,request['native'])
        return None
    if plan['library']!=library:raise FileOperationError('different_library','操作的图库已变化',403)
    keys={} if row['kind']=='delete' else _name_keys(cat,plan['resources'])
    key=uuid.uuid5(uuid.NAMESPACE_URL,library+':'+str(row['user_id'])+':'+row['operation_id']).hex
    for index,item in enumerate(plan['resources']):
        source=Path(item['source']);destination=Path(item['destination']) if item['destination'] else None
        item['original']=files.fingerprint(source)
        item['mode']='reuse' if item.get('reuse') else 'delete' if row['kind']=='delete' or item.get('retired') else ('copy' if item.get('keep_source') else 'move' if item['original']['device']==files.stat_key(destination.parent.resolve())['device'] else 'copy')
        if item.get('keep_source'):
            from fusion_copy_files import check_metadata_source
            check_metadata_source(item)
        parent=destination.parent if item['mode']=='copy' else source.parent
        item['temporary']=str(parent/('.photofusion-'+key+'-'+str(index)+'.part'))
        item['parked']=str(source.parent/('.photofusion-'+key+'-'+str(index)+'.cleanup'))
        item['rollback_parked']=str((destination.parent if destination else source.parent)/('.photofusion-'+key+'-'+str(index)+'.rollback'))
        item['name_key']=keys.get(item['new_name'])
        if any(files.lexists(item[field]) for field in ('temporary','parked','rollback_parked')):
            raise FileOperationError('temporary_exists','文件恢复位置已有内容，未覆盖任何文件',409)
    primary=plan['resources'][0]['original']
    if not files.stat_signature_matches(primary,plan['base']['stat']):
        raise FileOperationError('fusion_file_conflict','原片已经变化，请重新确认文件操作',409)
    _persist_plan(cat,library,row,plan);checkpoint('prepared')
    _write_marker(cat,library,row);checkpoint('marked')
    return plan


def _cancel_check(cat, library, row):
    current=read(cat,library,row['user_id'],row['operation_id'])
    if current['cancel_requested']:raise OperationCancelled('文件操作已取消')
    actor_grant(cat,library,current)


def _stage(cat, library, row, plan, checkpoint):
    if plan.get('organize_directories'):
        from fusion_organize import create_directories
        create_directories(cat,library,row,plan,checkpoint)
    for index,item in enumerate(plan['resources']):
        _cancel_check(cat,library,row)
        if item['mode']!='copy':continue
        def created(identity):
            item['temporary_owner']=identity
            _persist_plan(cat,library,row,plan)
            checkpoint('copy_created:'+str(index))
        last_check=[0.0]
        def check():
            if time.monotonic()-last_check[0]>.5:
                _cancel_check(cat,library,row);last_check[0]=time.monotonic()
        files.stage_copy(item['source'],item['temporary'],item['original'],on_created=created,check_cancelled=check)
        checkpoint('copied:'+str(index))
    _persist_plan(cat,library,row,plan,'moving');checkpoint('moving')
    # Keep the primary visible at its old location until its companions move.
    indices=list(reversed(range(len(plan['resources']))))
    if plan.get('native_origin'):
        indices.sort(key=lambda index:not plan['resources'][index].get('retired',False))
    for index in indices:
        item=plan['resources'][index];_cancel_check(cat,library,row)
        if not files.matches(item['source'],item['original']):raise files.FileChanged('原片在移动前变化，正在恢复原位置')
        if item['mode']=='reuse':
            if not files.matches(item['destination'],item['original'],False):raise files.FileChanged('待登记的原有副本已经变化，未覆盖它')
            continue
        if item['mode'] in ('move','delete'):
            files.rename_no_replace(item['source'],item['temporary']);checkpoint('parked:'+str(index))
        if item['mode']!='delete':
            files.rename_no_replace(item['temporary'],item['destination']);checkpoint('moved:'+str(index))


def _commit(cat, library, row, plan, checkpoint):
    if plan.get('copy_catalog'):
        from fusion_copy_files import commit
        return commit(cat,library,row,plan,checkpoint)
    actor_grant(cat,library,read(cat,library,row['user_id'],row['operation_id']))
    _preserve_thumbnails(cat,library,plan)
    result=dict(position=plan['result'],deleted=row['kind']=='delete',resources=len(plan['resources']),photo_id=plan['photo_uuid'])
    with cat.db(library,True) as c:
        c.execute('BEGIN IMMEDIATE');_check_rows(c,plan)
        current=c.execute('SELECT cancel_requested FROM fusion_file_operations WHERE id=?',(row['id'],)).fetchone()
        if current[0]:raise OperationCancelled('文件操作已取消')
        for item in plan['resources']:
            if item['id'] is None:continue
            if row['kind']=='delete' or plan.get('remove_rows') or item.get('retired'):c.execute('DELETE FROM afiles WHERE id=?',(item['id'],))
            else:c.execute('UPDATE afiles SET name=?,name_pinyin=?,folder_id=? WHERE id=?',(item['new_name'],item['name_key'],plan['folder_id'],item['id']))
        c.execute("UPDATE fusion_file_operations SET phase='committed',result=?,updated_at=? WHERE id=?",(_json(result),int(time.time()),row['id']))
    checkpoint('committed');cat.changed()


def _preserve_thumbnails(cat, library, plan):
    # Native thumbnails are content-keyed but stored under the native album.
    # Keep the old shared cache and exclusively publish a checked copy for the
    # new album before committing paths (important for RAW/HEIC decoders).
    if plan['operation']=='delete' or plan.get('remove_rows'):return
    for item in plan['resources']:
        if item.get('retired'):continue
        if item['id'] is None or item['album_id']==plan['album_id']:continue
        with cat.db(library) as c:
            row=c.execute('SELECT thumb_key,thumb_data FROM athumbs WHERE file_id=?',(item['id'],)).fetchone()
        if not row or row['thumb_data'] or not row['thumb_key']:continue
        key=row['thumb_key']
        if not re.fullmatch(r'[A-Za-z0-9_-]{2,128}',key):continue
        root=Path(cat.config['cachePath'])/library
        for extension in ('.jpg','.webp','.png'):
            source=root/str(item['album_id'])/key[:2]/(key+extension)
            if not source.is_file():continue
            destination=root/str(plan['album_id'])/key[:2]/source.name
            destination.parent.mkdir(parents=True,exist_ok=True)
            expected=files.fingerprint(source)
            if destination.exists():
                if not files.matches(destination,expected,original_identity=False):
                    raise FileOperationError('thumbnail_conflict','目标相册的缩略图缓存不同，未覆盖缓存，请在电脑重新生成缩略图',409)
                continue
            temporary=destination.with_name('.photofusion-cache-'+uuid.uuid4().hex+'.part')
            try:
                files.stage_copy(source,temporary,expected)
                try:files.rename_no_replace(temporary,destination)
                except FileExistsError:
                    if not files.matches(destination,expected,original_identity=False):raise
            finally:
                if temporary.exists():temporary.unlink()


def _owned_cleanup(path, owner):
    actual=files.actual_path(path)
    if actual is None:return
    if not files.owner_matches(actual,owner):raise files.RecoveryRequired('临时文件身份已变化，已保留内容')
    files.unlink(actual)


def _finish(cat, library, row, plan, checkpoint):
    warnings=[]
    for index,item in enumerate(plan['resources']):
        if item['mode']=='delete':
            if files.lexists(item['temporary']):
                if not files.matches(item['temporary'],item['original']):raise files.RecoveryRequired('待清理原片已变化，已保留')
                _owned_cleanup(item['temporary'],item['original'])
        else:
            if not files.matches(item['destination'],item['original'],original_identity=item['mode']=='move'):
                raise files.RecoveryRequired('目标照片已变化或缺失，已保留可恢复内容')
            consume_staged=False
            if item.get('consume_staged_source'):
                from fusion_copy_files import can_consume_staged_source
                consume_staged=can_consume_staged_source(cat,library,row,plan,item)
            if item['mode']=='copy' and (not item.get('keep_source') or consume_staged):
                warning=files.remove_original(item['source'],item['parked'],item['original'])
                if warning:warnings.append(warning)
        checkpoint('cleaned:'+str(index))
    if plan.get('owned_staging'):
        from fusion_copy_files import clean_staging
        clean_staging(cat,library,row,plan)
    current=read(cat,library,row['user_id'],row['operation_id']);result=json.loads(current['result'])
    result['warnings']=warnings
    # Record completion before removing the scan barrier. If the process stops
    # here, recovery clears only this job's marker and never replays cleanup
    # against later native operations.
    _update(cat,library,row,'done',result=result,error=None);checkpoint('done_recorded')
    _clear_marker(cat,library,row);cat.changed();checkpoint('done')
    request=json.loads(row['request'])
    if request.get('native',{}).get('organize'):
        from fusion_organize import cleanup_intent
        cleanup_intent(cat,request['native'])


def _restore_move(item):
    candidates=[]
    for path in (item['source'],item['temporary'],item['destination']):
        if not path:continue
        actual=files.actual_path(path)
        if actual and actual not in candidates and files.matches(actual,item['original']):candidates.append(actual)
    if not candidates:raise files.RecoveryRequired('未找到原片的已校验版本，已保留所有位置供检查')
    source=Path(item['source']);found=candidates[0];existing=files.actual_path(source)
    if found==source and found.name==source.name:return
    if existing and not os.path.samefile(existing,found):raise files.RecoveryRequired('原位置出现其他文件，未覆盖它')
    # On Windows source/target can alias the same file with different case.
    if existing:
        temporary=Path(item['temporary'])
        if found!=temporary:files.rename_no_replace(found,temporary)
        files.rename_no_replace(temporary,source)
    else:files.rename_no_replace(found,source)


def _rollback(cat, library, row, plan, checkpoint):
    indices=list(reversed(range(len(plan['resources']))))
    if plan.get('native_origin'):
        indices.sort(key=lambda index:bool(plan['resources'][index].get('retired')))
    for index in indices:
        item=plan['resources'][index]
        if item['mode']=='reuse':continue
        if item['mode'] in ('move','delete'):
            _restore_move(item)
        else:
            if not files.matches(item['source'],item['original']):
                raise files.RecoveryRequired('原位置已变化，副本仍保留，请检查后恢复')
            temporary=files.actual_path(item['temporary'])
            if temporary:
                owner=item.get('temporary_owner')
                if owner:_owned_cleanup(temporary,owner)
                elif files.stat_key(temporary)['size']==0:files.unlink(temporary)
                else:raise files.RecoveryRequired('复制临时文件尚未确认身份，已保留')
            destination=files.actual_path(item['destination'])
            if destination and item.get('temporary_owner') and files.owner_matches(destination,item['temporary_owner']):
                if not files.matches(destination,item['original'],original_identity=False):
                    raise files.RecoveryRequired('目标副本已有新内容，未删除它')
                warning=files.remove_original(destination,item['rollback_parked'],files.fingerprint(destination))
                if warning:raise files.RecoveryRequired('目标位置已变化，请检查保留的文件')
        checkpoint('restored:'+str(index))
    if plan.get('organize_directories'):
        from fusion_organize import rollback_directories
        rollback_directories(plan)
    _clear_marker(cat,library,row)


def recover(cat, library, row, checkpoint=None):
    checkpoint=checkpoint or (lambda _:None);trusted_route(cat,library,row)
    if row['phase']=='done':
        if marker_owned(cat,library,row):_clear_marker(cat,library,row)
        return
    if not row['plan']:raise files.RecoveryRequired('文件恢复记录不完整，未猜测原片位置')
    plan=json.loads(row['plan'])
    if plan.get('library')!=library:raise FileOperationError('untrusted_recovery','导入的文件任务不能操作原图库',403)
    if row['result'] is not None:
        _finish(cat,library,row,plan,checkpoint)
    else:
        _rollback(cat,library,row,plan,checkpoint)
        _update(cat,library,row,'cancelled' if row['cancel_requested'] else 'queued',plan=None,error=None)
    cat.changed()


def execute(cat, library, user_id, operation_id, checkpoint=None):
    checkpoint=checkpoint or (lambda _:None)
    with exclusive(library_config(cat,library)['database']):
        row=read(cat,library,user_id,operation_id)
        if not row:raise FileOperationError('missing_job','文件任务已不存在',404)
        trusted_route(cat,library,row)
        if json.loads(row['request']).get('native',{}).get('scope')=='folder_recycle':
            from fusion_folder_recycle import execute_locked
            return execute_locked(cat,library,row,checkpoint)
        if json.loads(row['request']).get('native',{}).get('scope')=='folder':
            from fusion_local_folders import execute_locked
            return execute_locked(cat,library,row,checkpoint)
        if row['phase']=='done':
            if marker_owned(cat,library,row):_clear_marker(cat,library,row)
            if json.loads(row['request']).get('native',{}).get('organize'):
                from fusion_organize import cleanup_intent
                cleanup_intent(cat,json.loads(row['request'])['native'])
            return row
        if row['phase'] in ('failed','cancelled'):return row
        if row['phase'] in ('prepared','moving','committed','needs_attention','recovering'):
            recover(cat,library,row,checkpoint);row=read(cat,library,user_id,operation_id)
        if row['phase']!='queued':return row
        if marker_path(cat,library).exists():raise files.RecoveryRequired('另一个文件任务尚未恢复')
        try:
            _cancel_check(cat,library,row)
            plan=_prepare(cat,library,row,checkpoint)
            if plan is None:return read(cat,library,user_id,operation_id)
            _stage(cat,library,row,plan,checkpoint)
            _commit(cat,library,row,plan,checkpoint)
            _finish(cat,library,row,plan,checkpoint)
        except Exception as error:
            from fusion_native import NativeUnavailable
            if isinstance(error,NativeUnavailable) and not marker_path(cat,library).exists():raise
            current=read(cat,library,user_id,operation_id)
            details=_error(error)
            if current['result'] is not None or marker_path(cat,library).exists():
                try:
                    recover(cat,library,current,checkpoint)
                except Exception as recovery_error:
                    details['recovery_message']=_error(recovery_error)['message']
                    _update(cat,library,current,'needs_attention',error=details)
                    return read(cat,library,user_id,operation_id)
                if current['result'] is not None:
                    return read(cat,library,user_id,operation_id)
            _update(cat,library,row,'cancelled' if isinstance(error,OperationCancelled) else 'failed',error=details)
        return read(cat,library,user_id,operation_id)


def _error(error):
    if isinstance(error,FileExistsError):
        return dict(code='destination_exists',message='目标名称已经出现，未覆盖它；正在保留原位置',status=409)
    if isinstance(error,OSError):
        if getattr(error,'winerror',None)==112 or error.errno==28:
            return dict(code='disk_full',message='目标磁盘空间不足，已保留原片与恢复记录，请释放空间后重试',status=507)
        return dict(code='filesystem_unavailable',message='文件被占用、权限不足或位置已变化，请检查文件任务',status=409)
    if isinstance(error,sqlite3.Error):
        return dict(code='catalog_update_failed',message='管理库未能保存，正在恢复原位置',status=503)
    value=dict(code=getattr(error,'code','file_operation_failed'),message=str(error)[:600],status=getattr(error,'status',409))
    if isinstance(error,FileOperationError) and error.context is not None:value['context']=error.context
    return value
