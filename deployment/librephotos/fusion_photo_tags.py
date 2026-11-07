"""Atomic offline tag selections over native atags/afile_tags, without media IO.

The typed-name create-or-resolve behaviour reuses the fixed MIT LibrePhotos
tag API contract. Photo/tag incarnations, preconditions and durable receipts
bind that behaviour to Photo Fusion's existing library rather than a new index.
"""
import hashlib
import json
import re
import time
import uuid
from fusion_file_plan import FileOperationError
from fusion_permissions import permit


def _error(code, message, context=None):
    raise FileOperationError(code, message, 409, context)


def _name(value):
    if not isinstance(value,str) or not value.strip() or len(value.strip())>150:
        raise ValueError('标签名应为 1 至 150 个字')
    return value.strip()


def _identity(value):
    if not isinstance(value,dict) or set(value)!={'id','name','incarnation'}:
        raise ValueError('标签原值无效，请重新读取')
    if type(value['id']) is not int or not 0<value['id']<=9007199254740991:
        raise ValueError('标签编号无效')
    if not isinstance(value['incarnation'],str) or not re.fullmatch('[a-f0-9]{32}',value['incarnation']):
        raise ValueError('标签身份无效')
    if not isinstance(value['name'],str) or not value['name']:raise ValueError('标签原名称无效')
    return dict(value)


def _request(value):
    if not isinstance(value,dict) or set(value)!={'operation_id','photo_id','incarnation','base_revision','base','tags'}:
        raise ValueError('标签修改请求无效')
    if not isinstance(value['operation_id'],str) or not re.fullmatch('[A-Za-z0-9_.:-]{20,128}',value['operation_id']):
        raise ValueError('标签操作编号无效')
    if not isinstance(value['photo_id'],str) or str(uuid.UUID(value['photo_id']))!=value['photo_id']:raise ValueError('照片编号无效')
    if not isinstance(value['incarnation'],str) or not re.fullmatch('[a-f0-9]{32}',value['incarnation']):
        raise ValueError('照片身份无效')
    if not isinstance(value['base_revision'],str) or not re.fullmatch('0|[1-9][0-9]*',value['base_revision']):raise ValueError('标签原版本无效')
    if any(not isinstance(value[k],list) or len(value[k])>1000 for k in ('base','tags')):
        raise ValueError('每张照片最多处理 1000 个标签')
    base=[_identity(tag) for tag in value['base']]
    if len({t['id'] for t in base})!=len(base):raise ValueError('标签原值不能重复')
    tags=[]
    for tag in value['tags']:
        if isinstance(tag,dict) and set(tag)=={'name'}:tags.append(dict(name=_name(tag['name'])))
        else:tags.append(_identity(tag))
    return dict(value,base=sorted(base,key=lambda t:t['id']),tags=tags)


def _tag(cat,library,row):
    return dict(id=cat.wire_id('tag',library,row['id']),name=row['name'],incarnation=row['token'])


def _snapshot(cat,photo,c):
    incarnation=c.execute('SELECT i.token FROM fusion_file_incarnations i JOIN afiles a ON a.id=i.file_id WHERE a.id=?',(photo['id'],)).fetchone()
    if not incarnation:raise PermissionError('照片已移除或身份不可用')
    tags=[_tag(cat,photo['library'],row) for row in c.execute('''SELECT t.id,t.name,i.token FROM atags t
        JOIN afile_tags ft ON ft.tag_id=t.id JOIN fusion_tag_incarnations i ON i.tag_id=t.id
        WHERE ft.file_id=? ORDER BY t.id''',(photo['id'],))]
    revision=c.execute('SELECT value FROM fusion_photo_versions WHERE file_id=?',(photo['id'],)).fetchone()
    return dict(photo_id=photo['uuid'],incarnation=incarnation[0],revision=str(revision[0] if revision else 0),tags=sorted(tags,key=lambda tag:tag['id']))


def snapshot(cat,grant,photo_id):
    photo=cat.photo(photo_id,grant)
    with cat.db(photo['library']) as c:
        c.execute('BEGIN')
        return _snapshot(cat,photo,c)


def choices(cat,grant,photo_id,query='',cursor=0):
    photo=cat.photo(photo_id,grant)
    if not isinstance(query,str) or len(query)>150 or not 0<=cursor<=9007199254740991:raise ValueError('标签查询无效')
    with cat.db(photo['library']) as c:
        grouped='group_id' in {r[1] for r in c.execute('PRAGMA table_info(atags)')}
        group='LEFT JOIN atag_groups g ON g.id=t.group_id' if grouped else ''
        label="COALESCE(g.name,'')" if grouped else "''"
        rows=c.execute(f'''SELECT t.id,t.name,i.token,{label} AS group_name,
            (SELECT COUNT(*) FROM afile_tags ft WHERE ft.tag_id=t.id) AS photo_count
            FROM atags t JOIN fusion_tag_incarnations i ON i.tag_id=t.id {group}
            WHERE t.id>? AND instr(lower(t.name),lower(?))>0 ORDER BY t.id LIMIT 101''',(cursor,query)).fetchall()
        results=[dict(**_tag(cat,photo['library'],row),group_name=row['group_name'],photo_count=row['photo_count']) for row in rows[:100]]
    return dict(results=results,next_cursor=rows[99]['id'] if len(rows)>100 else None)


def change(cat,grant,user_id,value):
    permit(grant,'edit');request=_request(value);operation=request['operation_id']
    fingerprint=hashlib.sha256(json.dumps({k:v for k,v in request.items() if k!='operation_id'},sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
    with cat.state() as c:route=c.execute('SELECT * FROM operation_routes WHERE user_id=? AND operation_id=?',(user_id,operation)).fetchone()
    if route:
        if route['kind']!='photo_tags' or route['fingerprint']!=fingerprint:_error('operation_reused','同一标签操作编号不能提交不同内容')
        library=route['library']
        if library not in {lib['id'] for lib in cat.libraries(grant)}:raise PermissionError('原任务所属图库已不再授权')
        with cat.db(library) as c:receipt=c.execute('SELECT * FROM fusion_photo_tag_receipts WHERE user_id=? AND operation_id=?',(user_id,operation)).fetchone()
        if receipt:return json.loads(receipt['result'])
    photo=cat.photo(request['photo_id'],grant);library=photo['library']
    if route and library!=route['library']:raise PermissionError('照片不属于原操作图库')
    with cat.state() as c:
        c.execute('BEGIN IMMEDIATE')
        c.execute('INSERT OR IGNORE INTO operation_routes VALUES (?,?,?,?,?,?)',(user_id,operation,'photo_tags',fingerprint,library,int(time.time())))
        saved=c.execute('SELECT * FROM operation_routes WHERE user_id=? AND operation_id=?',(user_id,operation)).fetchone()
        if saved['kind']!='photo_tags' or saved['fingerprint']!=fingerprint or saved['library']!=library:_error('operation_reused','同一操作编号已用于其他内容')
    with cat.db(library,True) as c:
        c.execute('BEGIN IMMEDIATE')
        receipt=c.execute('SELECT * FROM fusion_photo_tag_receipts WHERE user_id=? AND operation_id=?',(user_id,operation)).fetchone()
        if receipt:return json.loads(receipt['result'])
        current=_snapshot(cat,photo,c)
        context=dict(base=dict(photo_id=request['photo_id'],incarnation=request['incarnation'],revision=request['base_revision'],tags=request['base']),current=current,requested=request['tags'])
        if current['incarnation']!=request['incarnation']:_error('fusion_tag_photo_changed','照片身份已改变，未应用旧标签修改',context)
        selected=[];missing=[]
        for tag in request['tags']:
            if 'id' in tag:
                tag_library,local=cat.local_id('tag',tag['id'],grant)
                row=c.execute('SELECT t.id,t.name,i.token FROM atags t JOIN fusion_tag_incarnations i ON i.tag_id=t.id WHERE t.id=?',(local,)).fetchone() if tag_library==library else None
                if row is None or _tag(cat,library,row)!=tag:_error('fusion_tag_conflict','选中的标签已更改，请重新选择',context)
            else:row=c.execute('SELECT t.id,t.name,i.token FROM atags t JOIN fusion_tag_incarnations i ON i.tag_id=t.id WHERE t.name=?',(tag['name'],)).fetchone()
            if row is not None:selected.append(row['id'])
            else:missing.append(tag['name'])
        current_ids={t['id'] for t in current['tags']};wanted={cat.wire_id('tag',library,local) for local in selected}
        if current['tags']!=request['base'] and (missing or current_ids!=wanted):_error('fusion_tag_conflict','电脑上的标签已更改，请确认两边的标签',context)
        for name in sorted(set(missing)):
            grouped='group_id' in {r[1] for r in c.execute('PRAGMA table_info(atags)')}
            if grouped:
                group=c.execute('SELECT id FROM atag_groups ORDER BY is_default DESC,id LIMIT 1').fetchone()
                if not group:raise ValueError('请先在电脑建立标签分组')
                local=c.execute('INSERT INTO atags(name,group_id) VALUES (?,?)',(name,group[0])).lastrowid
            else:local=c.execute('INSERT INTO atags(name) VALUES (?)',(name,)).lastrowid
            selected.append(local)
        existing={row[0] for row in c.execute('SELECT tag_id FROM afile_tags WHERE file_id=?',(photo['id'],))}
        changed=existing!=set(selected)
        if changed:
            c.execute('DELETE FROM afile_tags WHERE file_id=?',(photo['id'],))
            c.executemany('INSERT INTO afile_tags(file_id,tag_id) VALUES (?,?)',[(photo['id'],local) for local in sorted(set(selected))])
            c.execute('UPDATE afiles SET has_tags=EXISTS(SELECT 1 FROM afile_tags WHERE file_id=?) WHERE id=?',(photo['id'],photo['id']))
        result=_snapshot(cat,photo,c)
        c.execute('INSERT INTO fusion_photo_tag_receipts VALUES (?,?,?,?,?)',(user_id,operation,fingerprint,json.dumps(result),int(time.time())))
    if changed:cat.changed()
    return result


def handle(request,cat,grant,user_id,path):
    from django.http import JsonResponse
    match=re.fullmatch('/api/photo-tags/([a-f0-9-]{36})(/choices)?',path)
    if match and request.method=='GET':
        if match[2]:return JsonResponse(choices(cat,grant,match[1],request.GET.get('q',''),int(request.GET.get('cursor','0'))))
        return JsonResponse(snapshot(cat,grant,match[1]))
    if path=='/api/photo-tags' and request.method=='POST':
        return JsonResponse(change(cat,grant,user_id,json.loads(request.body or b'{}')))
    return JsonResponse({'detail':'未知标签操作'},status=404)
