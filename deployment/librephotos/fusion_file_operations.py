"""Durable file-operation receipts in the existing native Photo Fusion catalog.

The shared host routes an operation to its first library. The native row and
its recovery plan survive HTTP loss and service restarts; no duplicate catalog
or replacement original is created. Filesystem execution is added below the
receipt/authorization layer and uses the native/service OS coordinator.
"""
import hashlib
import json
from pathlib import Path
import re
import time
import uuid

from fusion_file_plan import FileOperationError, plan as make_plan
from fusion_permissions import permit

TERMINAL = {'done','failed','cancelled','needs_attention'}
REQUEST_FIELDS = {'operation_id','photo_id','operation','base','name','target_folder','on_conflict','permanent'}


def _json(value):
    return json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False)


def _request(data):
    if not isinstance(data,dict) or set(data)-REQUEST_FIELDS:
        raise FileOperationError('invalid_request','文件操作请求包含未知字段')
    operation_id=data.get('operation_id')
    if not isinstance(operation_id,str) or not re.fullmatch(r'[A-Za-z0-9_.:-]{20,128}',operation_id):
        raise FileOperationError('invalid_operation_id','文件操作编号无效')
    try:
        photo_id=str(uuid.UUID(data.get('photo_id','')))
    except (ValueError,TypeError,AttributeError) as error:
        raise FileOperationError('invalid_photo','请选择有效的照片') from error
    if data.get('operation') not in ('rename','move','delete') or not isinstance(data.get('base'),dict):
        raise FileOperationError('invalid_request','请选择有效的文件操作并重新读取照片状态')
    if data['operation']=='delete' and data.get('permanent') is not True:
        raise FileOperationError('confirmation_required','永久删除需要明确确认')
    return dict(data,photo_id=photo_id)


def library_config(cat, library):
    value=next((item for item in cat.config['libraries'] if item['id']==library),None)
    if not value or not Path(value['database']).is_file():
        raise FileOperationError('unavailable_library','图库不可用',403)
    return value


def read(cat, library, user_id, operation_id):
    with cat.db(library) as c:
        row=c.execute('SELECT * FROM fusion_file_operations WHERE user_id=? AND operation_id=?',(user_id,operation_id)).fetchone()
    if not row:return None
    value=dict(row)
    # Older workers serialized cleared optional fields as JSON "null". They
    # are absence, not a committed result or a recovery plan to execute.
    for key in ('plan','result','error'):
        if value[key]=='null':value[key]=None
    return value


def enqueue(cat, grant, user_id, data, desktop=False):
    request=_request(data);operation_id=request['operation_id']
    fingerprint=hashlib.sha256(_json({k:v for k,v in request.items() if k!='operation_id'}).encode()).hexdigest()
    action='delete' if request['operation']=='delete' else 'edit'
    if not desktop:permit(grant,action)
    with cat.state() as c:
        route=c.execute('SELECT * FROM operation_routes WHERE user_id=? AND operation_id=?',(user_id,operation_id)).fetchone()
    if route:
        if route['kind']!='file' or route['fingerprint']!=fingerprint:
            raise FileOperationError('operation_reused','同一操作编号不能提交不同内容',409)
        library=route['library']
        if library not in {item['id'] for item in cat.libraries(grant)}:
            raise PermissionError('此文件任务的图库不再授权')
        existing=read(cat,library,user_id,operation_id)
        if existing:return library,existing
    else:
        preview=make_plan(cat,grant,request)
        if preview.get('skipped'):
            photo=cat.photo(request['photo_id'],grant);library=photo['library']
        else:library=preview['library']
        # Reserve the route separately so a crash between routing and insertion
        # can resume in the original library after settings or paths change.
        with cat.state() as c:
            c.execute('BEGIN IMMEDIATE')
            c.execute('INSERT OR IGNORE INTO operation_routes(user_id,operation_id,kind,fingerprint,library,created_at) VALUES (?,?,?,?,?,?)',
                      (user_id,operation_id,'file',fingerprint,library,int(time.time())))
            route=c.execute('SELECT * FROM operation_routes WHERE user_id=? AND operation_id=?',(user_id,operation_id)).fetchone()
            if route['kind']!='file' or route['fingerprint']!=fingerprint or route['library']!=library:
                raise FileOperationError('operation_reused','文件操作编号已被其他内容使用',409)
    library_config(cat,library)
    with cat.db(library,True) as c:
        now=int(time.time())
        c.execute('''INSERT OR IGNORE INTO fusion_file_operations(user_id,operation_id,fingerprint,kind,phase,desktop,grant_revision,request,created_at,updated_at)
            VALUES (?,?,?,?,'queued',?,?,?,?,?)''',
            (user_id,operation_id,fingerprint,request['operation'],int(desktop),grant['revision'] if grant else None,_json(request),now,now))
        row=dict(c.execute('SELECT * FROM fusion_file_operations WHERE user_id=? AND operation_id=?',(user_id,operation_id)).fetchone())
        if row['fingerprint']!=fingerprint:raise FileOperationError('operation_reused','文件操作编号已被其他内容使用',409)
    return library,row


def actor_grant(cat, library, row):
    library_config(cat,library)
    trusted_route(cat,library,row)
    if row['desktop']:
        return dict(libraries=_json([library]),user_id=row['user_id'])
    grant=cat.grant(row['user_id'])
    if not cat.config.get('enabled') or not grant or not grant['enabled'] or grant['revision']!=row['grant_revision'] or library not in json.loads(grant['libraries']):
        raise FileOperationError('permission_changed','账号或图库权限已变化，未继续旧文件操作',403)
    permit(grant,'delete' if row['kind']=='delete' else 'edit')
    return grant


def trusted_route(cat, library, row):
    # A restored/imported catalog is data, not permission to replay old disk
    # instructions. Only an operation registered by this host may execute.
    with cat.state() as c:
        route=c.execute('SELECT * FROM operation_routes WHERE user_id=? AND operation_id=?',(row['user_id'],row['operation_id'])).fetchone()
    request=json.loads(row['request'])
    fingerprint=hashlib.sha256(_json({k:v for k,v in request.items() if k!='operation_id'}).encode()).hexdigest()
    if not route or route['kind']!='file' or route['library']!=library or route['fingerprint']!=row['fingerprint'] or fingerprint!=row['fingerprint']:
        raise FileOperationError('untrusted_recovery','导入的管理库不能自动重放文件操作，请重新确认',403)


def _update(cat, library, row, phase, **values):
    allowed={'plan','result','error'}
    if set(values)-allowed:raise ValueError('Invalid file-operation state field')
    with cat.db(library,True) as c:
        c.execute('UPDATE fusion_file_operations SET phase=?,updated_at=?'+''.join(','+key+'=?' for key in values)+' WHERE id=?',
                  (phase,int(time.time()),*(None if value is None else _json(value) for value in values.values()),row['id']))


def public(cat, library, row):
    identifier=cat.wire_id('file_job',library,row['id'])
    result=json.loads(row['result']) if row['result'] else None
    error=json.loads(row['error']) if row['error'] else None
    request=json.loads(row['request'])
    return dict(id=identifier,operation_id=row['operation_id'],operation=row['kind'],file_name=request.get('base',{}).get('name',''),state=row['phase'],finished=row['phase'] in TERMINAL,result=result,error=error)


def get(cat, grant, user_id, identifier, desktop=False):
    library,local=cat.local_id('file_job',identifier,grant)
    with cat.db(library) as c:row=c.execute('SELECT * FROM fusion_file_operations WHERE id=?',(local,)).fetchone()
    if not row or (not desktop and row['user_id']!=user_id):raise PermissionError('文件任务不存在或未授权')
    return library,dict(row)
