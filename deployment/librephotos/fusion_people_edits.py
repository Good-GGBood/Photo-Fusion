"""Atomic review of the native persons/faces; no image writes or second face DB.

Wire operations follow the pinned LibrePhotos person/face APIs. Optional Fusion
preconditions protect a review opened before another client changed the rows.
Durable operation receipts make a lost successful reply safe to retry.
"""
import hashlib
import json
import re
import time
from fusion_people import People, UNKNOWN, identifier
from fusion_permissions import permit
from fusion_file_plan import FileOperationError
from fusion_conflicts import MetadataConflict


def conflict(message='人物或人脸已更改，请刷新后重新确认'):
    raise FileOperationError('fusion_people_conflict',message,409)


def name(value):
    if not isinstance(value,str) or not value.strip() or len(value.strip())>150 or any(ord(ch)<32 for ch in value):
        raise ValueError('人物姓名应为 1 至 150 个字')
    return value.strip()


def proof(data,kind,rows):
    expected=data.get('fusion_preconditions')
    if expected is None:return
    if not isinstance(expected,dict) or set(expected)-{'faces','persons'}:raise ValueError('人物原版本无效')
    for key,values in expected.items():
        if not isinstance(values,dict) or len(values)>500:raise ValueError('人物原版本无效')
        for wire,revision in values.items():
            identifier(wire)
            if not isinstance(revision,str) or not re.fullmatch('[a-f0-9]{64}',revision):raise ValueError('人物原版本无效')
    revisions=expected.get(kind,{})
    for row in rows:
        revision=People.face_revision(row) if kind=='faces' else People.person_revision(row)
        if revisions.get(str(row['wire']))!=revision:conflict()


def visible(cat,grant,photos):
    allowed={p['uuid'] for p in cat.photos(grant) if not p['folder_search_excluded']}
    if not set(photos)<=allowed:raise PermissionError('相关照片已隐藏、移除或不再授权')


def receipt(cat,grant,user,operation,fingerprint):
    if operation is None:return None
    with cat.state() as c:
        route=c.execute('SELECT * FROM operation_routes WHERE user_id=? AND operation_id=?',(user,operation)).fetchone()
    if not route:return None
    if route['kind']!='people' or route['fingerprint']!=fingerprint:
        raise FileOperationError('operation_reused','同一操作编号不能提交不同内容',409)
    if route['library'] not in {lib['id'] for lib in cat.libraries(grant)}:raise PermissionError('原操作图库已不再授权')
    with cat.db(route['library']) as c:
        row=c.execute('SELECT result,photos FROM fusion_people_receipts WHERE user_id=? AND operation_id=?',(user,operation)).fetchone()
    if row:
        visible(cat,grant,json.loads(row['photos']))
        return json.loads(row['result'])
    return None


def change(cat,grant,user,path,method,data):
    permit(grant,'edit')
    if not isinstance(data,dict):raise ValueError('人物修改请求应为对象')
    match=re.fullmatch('/api/persons/([1-9][0-9]*)(?:/(merge|remove-photos))?',path)
    if match:
        wire=identifier(match[1]);action=match[2] or 'edit'
        if method!=('PATCH' if action=='edit' else 'POST'):raise ValueError('不支持此人物操作')
    elif path in ('/api/labelfaces','/api/deletefaces','/api/restore-faces') and method=='POST':
        wire=None;action=path.rsplit('/',1)[-1]
    else:raise FileOperationError('people_operation_unavailable','此人物操作尚未接入，请刷新后使用当前人物整理功能',405)
    keys={
        'edit':{'newPersonName','cover_photo','fusion_base_name'},
        'merge':{'person'},'remove-photos':{'photo_ids'},
        'labelfaces':{'face_ids','person_name','person_id'},
        'deletefaces':{'face_ids'},'restore-faces':{'face_ids'},
    }[action]|{'fusion_operation_id','fusion_preconditions'}
    if set(data)-keys:raise ValueError('人物操作包含不支持的字段')
    operation=data.get('fusion_operation_id')
    if operation is not None and (not isinstance(operation,str) or not re.fullmatch('[A-Za-z0-9_.:-]{20,128}',operation)):raise ValueError('人物操作编号无效')
    fingerprint=hashlib.sha256(json.dumps([path,method,{k:v for k,v in data.items() if k!='fusion_operation_id'}],sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
    saved=receipt(cat,grant,user,operation,fingerprint)
    if saved is not None:return saved
    original=People(cat,grant)
    if wire is not None:
        person=original.person(wire);library=person['library']
    else:
        ids=data.get('face_ids')
        if not isinstance(ids,list) or not 1<=len(ids)<=500:raise ValueError('每批请选择 1 至 500 张人脸')
        ids=list(dict.fromkeys(identifier(v) for v in ids))
        faces=[original.face(id,deleted=action=='restore-faces') for id in ids]
        libraries={face['library'] for face in faces}
        if len(libraries)!=1:raise ValueError('请按图库分别整理人物')
        library=libraries.pop()
    if operation is not None:
        with cat.state() as c:
            c.execute('BEGIN IMMEDIATE')
            c.execute('INSERT OR IGNORE INTO operation_routes VALUES (?,?,?,?,?,?)',(user,operation,'people',fingerprint,library,int(time.time())))
            route=c.execute('SELECT * FROM operation_routes WHERE user_id=? AND operation_id=?',(user,operation)).fetchone()
            if (route['kind'],route['fingerprint'],route['library'])!=('people',fingerprint,library):
                raise FileOperationError('operation_reused','同一操作编号已用于其他内容',409)
    affected=set()
    with cat.db(library,True) as c:
        c.execute('BEGIN IMMEDIATE')
        # Visibility, review state and the comparisons are re-read under the
        # same write lock. No stale membership is used for a write.
        current=People(cat,grant,connections={library:c})
        if operation is not None:
            row=c.execute('SELECT result,photos FROM fusion_people_receipts WHERE user_id=? AND operation_id=?',(user,operation)).fetchone()
            if row:
                visible(cat,grant,json.loads(row['photos']))
                return json.loads(row['result'])
        if wire is not None:
            person=current.person(wire);proof(data,'persons',[person])
            affected.update(f['photo']['uuid'] for f in person['faces'])
        else:
            faces=[current.face(id,deleted=action=='restore-faces') for id in ids]
            proof(data,'faces',faces);affected.update(f['photo']['uuid'] for f in faces)
        if action=='edit':
            if bool('newPersonName' in data)==bool('cover_photo' in data):raise ValueError('请选择改名或设置封面中的一项')
            if 'newPersonName' in data:
                requested=name(data['newPersonName'])
                if requested==UNKNOWN:raise ValueError('该名称用于未识别人脸，请使用其他姓名')
                if 'fusion_base_name' in data:
                    base=data['fusion_base_name']
                    if base is not None and not isinstance(base,str):raise ValueError('原人物姓名无效')
                    if person['name']!=requested and person['name']!=base:
                        raise MetadataConflict([dict(person_id=wire,field='person_name',base=base,current=person['name'],requested=requested)])
                if person['name']!=requested:c.execute('UPDATE persons SET name=? WHERE id=?',(requested,person['id']))
            else:
                cover=next((f for f in person['faces'] if data['cover_photo'] in (f['photo']['uuid'],f['photo']['image_hash'])),None)
                if not cover:raise PermissionError('封面必须是此人物可访问的照片')
                c.execute('UPDATE persons SET cover_face_id=?,thumbnail=NULL WHERE id=?',(cover['id'],person['id']))
            after=People(cat,grant,connections={library:c})
            result=dict(after.person_wire(after.person(wire)),status=True)
        elif action=='merge':
            source=current.person(identifier(data.get('person')))
            if source['wire']==person['wire'] or source['library']!=library:raise ValueError('只能合并同一图库中的不同人物')
            proof(data,'persons',[source])
            # A phone cannot silently merge unseen faces from hidden photos.
            all_ids={row[0] for row in c.execute('SELECT id FROM faces WHERE person_id=?',(source['id'],))}
            if all_ids!={f['id'] for f in source['faces']}:raise PermissionError('该人物还有隐藏或已移除的人脸，请在电脑检查后再合并')
            target_files={row[0] for row in c.execute('SELECT file_id FROM faces WHERE person_id=?',(person['id'],))}
            if target_files&{f['file_id'] for f in source['faces']}:conflict('两个人物出现在同一张照片，请先确认各自的人脸归属')
            affected.update(f['photo']['uuid'] for f in source['faces'])
            c.execute('UPDATE fusion_face_state SET manual=1,ignored=0 WHERE face_id IN (SELECT id FROM faces WHERE person_id=?)',(source['id'],))
            c.execute('UPDATE faces SET person_id=? WHERE person_id=?',(person['id'],source['id']))
            c.execute('DELETE FROM persons WHERE id=?',(source['id'],))
            result=dict(moved=len(source['faces']),photo_count=len({f['file_id'] for f in source['faces']}),write_queued=False)
        elif action=='remove-photos':
            chosen=data.get('photo_ids')
            if not isinstance(chosen,list) or not 1<=len(chosen)<=500 or any(not isinstance(v,str) for v in chosen):raise ValueError('每批请选择 1 至 500 张照片')
            selected=[f for f in person['faces'] if f['photo']['uuid'] in chosen]
            if set(chosen)!={f['photo']['uuid'] for f in selected}:raise PermissionError('所选照片不属于此人物或不可访问')
            for face in selected:
                c.execute('UPDATE faces SET person_id=NULL WHERE id=?',(face['id'],))
                c.execute('UPDATE fusion_face_state SET manual=1,ignored=1 WHERE face_id=?',(face['id'],))
            result=dict(removed=len(selected),photo_count=len(set(chosen)),write_error=None)
        elif action=='labelfaces':
            requested=name(data.get('person_name'))
            target=None
            if requested!=UNKNOWN:
                if data.get('person_id') is not None:
                    target=current.person(identifier(data['person_id']))
                    if target['library']!=library:raise ValueError('人脸与人物必须在同一图库')
                    if target['name']!=requested:conflict('人物姓名已更改，请重新选择')
                    proof(data,'persons',[target])
                else:
                    candidates=c.execute('SELECT id FROM persons WHERE name=? ORDER BY id',(requested,)).fetchall()
                    if len(candidates)>1:conflict('存在同名人物，请从人物列表按编号选择')
                    if candidates:
                        target=next((p for p in current.people if p['library']==library and p['id']==candidates[0][0]),None)
                        if target is None:raise PermissionError('同名人物当前不可访问，请选择其他姓名')
                        proof(data,'persons',[target])
            selected_ids={f['id'] for f in faces}
            if requested!=UNKNOWN:
                if len({f['file_id'] for f in faces})!=len(faces):conflict('同一张照片的不同人脸不能归给同一个人物')
                if target and c.execute('SELECT 1 FROM faces WHERE person_id=? AND id NOT IN ('+','.join('?' for _ in faces)+') AND file_id IN ('+','.join('?' for _ in faces)+') LIMIT 1',(target['id'],*selected_ids,*(f['file_id'] for f in faces))).fetchone():
                    conflict('这张照片已有该人物的另一个人脸，请重新确认')
                if target is None:
                    local=c.execute('INSERT INTO persons(name,created_at) VALUES (?,?)',(requested,int(time.time()))).lastrowid
                    target=dict(id=local,wire=cat.wire_id('person',library,local))
            previous=[]
            for face in faces:
                old=current.face_wire(face)
                previous.append(dict(id=face['wire'],person=old['person'],cluster_person=None,classification_person=None))
                local=target['id'] if target else None
                if face['person_id']!=local:c.execute('UPDATE faces SET person_id=? WHERE id=?',(local,face['id']))
                if not face['manual'] or bool(face['ignored'])!=(target is None):c.execute('UPDATE fusion_face_state SET manual=1,ignored=? WHERE face_id=?',(int(target is None),face['id']))
            after=People(cat,grant,connections={library:c})
            rows=[dict(after.face_wire(after.face(id)),person_label_probability=1.0 if target else 0.0) for id in ids]
            result=dict(status=True,results=rows,updated=rows,not_updated=[],write_error=None,previous=previous)
        elif action in ('deletefaces','restore-faces'):
            deleting=action=='deletefaces'
            for face in faces:c.execute('UPDATE fusion_face_state SET deleted=? WHERE face_id=?',(int(deleting),face['id']))
            urls=[current.face_wire(f)['face_url'] for f in faces]
            result=dict(status=True,deleted_ids=ids,results=urls,deleted=urls,not_deleted=[]) if deleting else dict(restored_ids=ids,write_error=None)
        if operation is not None:
            c.execute('INSERT INTO fusion_people_receipts VALUES (?,?,?,?,?,?)',(user,operation,fingerprint,json.dumps(result,ensure_ascii=False),json.dumps(sorted(affected)),int(time.time())))
    cat.changed()
    return result
