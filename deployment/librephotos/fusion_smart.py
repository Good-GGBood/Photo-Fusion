"""Live native saved-rule albums; no Python rule interpreter or photo index."""
import base64
import hashlib
import hmac
import json
import re
import time
from fusion_native import call, NativeUnavailable
from fusion_file_plan import FileOperationError

MAX_AGE=900

def _stale():
    raise FileOperationError('fusion_smart_changed','规则或图库已变化，请刷新后继续查看',409)

def _integer(value,minimum=0,maximum=9007199254740991):
    if type(value) is not int or not minimum<=value<=maximum:raise ValueError('规则分页参数无效')
    return value

def _hex(value):
    if not isinstance(value,str) or not re.fullmatch('[0-9a-f]{64}',value):raise NativeUnavailable('电脑返回的规则版本无效')
    return value

def _decimal(value):
    if not isinstance(value,str) or not re.fullmatch('0|[1-9][0-9]*',value):raise NativeUnavailable('电脑返回的图库版本无效')
    return value

def _digest(value):return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()

def _scope(cat,grant,user_id):
    libs=cat.libraries(grant)
    return libs,_digest([user_id,grant.get('revision') if grant else None,[(lib['id'],lib['name']) for lib in libs]])

def _cursor(cat,value):
    data=base64.urlsafe_b64encode(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).decode().rstrip('=')
    signature=hmac.new(cat.config['secret'].encode(),data.encode(),hashlib.sha256).hexdigest()
    return data+'.'+signature

def _read_cursor(cat,raw,kind,scope):
    if not isinstance(raw,str) or len(raw)>4096:raise ValueError('规则分页游标无效')
    try:
        data,signature=raw.split('.')
        if not hmac.compare_digest(signature,hmac.new(cat.config['secret'].encode(),data.encode(),hashlib.sha256).hexdigest()):raise ValueError('signature')
        value=json.loads(base64.urlsafe_b64decode(data+'='*((-len(data))%4)))
        if not isinstance(value,dict) or value.get('kind')!=kind or value.get('scope')!=scope:raise ValueError('scope')
        as_of=_integer(value.get('as_of'),1)
        if not 0<=int(time.time())-as_of<=MAX_AGE:_stale()
        return value
    except FileOperationError:raise
    except (ValueError,TypeError,KeyError,UnicodeError):raise ValueError('规则分页游标无效，请刷新')

def _photos_revision(cat,libraries):
    values={}
    for library in libraries:
        with cat.db(library['id']) as c:values[library['id']]=c.execute('SELECT value FROM fusion_catalog_revision WHERE id=1').fetchone()[0]
    return _digest(values)

def _manifest(cat,libraries):
    value=call(cat.config,'smart_album_manifest',dict(libraries=[lib['id'] for lib in libraries]))
    if not isinstance(value,dict) or not isinstance(value.get('results'),list) or len(value['results'])!=len(libraries):raise NativeUnavailable('无法读取电脑规则列表')
    result={}
    for library,row in zip(libraries,value['results'],strict=True):
        if not isinstance(row,dict) or row.get('library')!=library['id']:raise NativeUnavailable('电脑规则所属图库不匹配')
        result[library['id']]=dict(count=_integer(row.get('count'),0,1000000),catalog_revision=_hex(row.get('catalog_revision')))
    return result

def _ids(values,limit):
    if not isinstance(values,list) or len(values)>limit:raise NativeUnavailable('电脑返回的规则照片无效')
    ids=[_integer(v,1) for v in values]
    if len(set(ids))!=len(ids):raise NativeUnavailable('电脑返回了重复的规则照片')
    return ids

def _pictures(cat,grant,library,ids,user_id):
    photos=cat.photos(grant,only_ids=ids,library_id=library)
    by_id={p['id']:p for p in photos if not p['folder_search_excluded']}
    if len(by_id)!=len(ids):_stale()
    return [cat.pig(by_id[id],user_id) for id in ids]

def _wire(cat,library,source_id):
    if not isinstance(source_id,str) or not 1<=len(source_id)<=256:raise NativeUnavailable('电脑规则编号无效')
    with cat.state() as c:
        c.execute('INSERT OR IGNORE INTO smart_keys(library,source_id) VALUES (?,?)',(library,source_id))
        local=c.execute('SELECT id FROM smart_keys WHERE library=? AND source_id=?',(library,source_id)).fetchone()[0]
    return cat.wire_id('smart',library,local)

def _definition(cat,library,row):
    if not isinstance(row,dict) or not isinstance(row.get('title'),str) or not isinstance(row.get('description'),str) or row.get('match') not in ('all','any'):raise NativeUnavailable('电脑规则格式无效')
    count=_integer(row.get('rule_count'),0,20)
    value=dict(id=_wire(cat,library['id'],row.get('source_id')),title=row['title'],description=row['description'],match=row['match'],rule_count=count,definition_revision=_hex(row.get('definition_revision')),library_name=library['name'])
    return value

def albums(cat,grant,user_id,cursor=None,page_size=10):
    page_size=_integer(page_size,1,10);libraries,scope=_scope(cat,grant,user_id)
    previous=_read_cursor(cat,cursor,'list',scope) if cursor else None
    as_of=previous['as_of'] if previous else int(time.time());position=_integer(previous.get('position'),0,len(libraries)) if previous else 0;offset=_integer(previous.get('offset'),0,1000000) if previous else 0
    photo_revision=_photos_revision(cat,libraries);manifest=_manifest(cat,libraries);stamp=_digest([manifest,photo_revision])
    if previous and previous.get('stamp')!=stamp:_stale()
    results=[]
    while position<len(libraries) and len(results)<page_size:
        library=libraries[position];metadata=manifest[library['id']];remaining=metadata['count']-offset
        if remaining<0:_stale()
        if not remaining:position+=1;offset=0;continue
        limit=min(page_size-len(results),remaining)
        reply=call(cat.config,'smart_album_list',dict(library=library['id'],offset=offset,limit=limit,as_of=as_of))
        if not isinstance(reply,dict) or reply.get('catalog_revision')!=metadata['catalog_revision'] or reply.get('count')!=metadata['count']:_stale()
        rows=reply.get('results')
        if not isinstance(rows,list) or len(rows)!=limit:raise NativeUnavailable('电脑规则列表不完整')
        _decimal(reply.get('photo_revision'))
        for row in rows:
            entry=_definition(cat,library,row);count=row.get('photo_count');error=row.get('error')
            if error is not None and not isinstance(error,str):raise NativeUnavailable('电脑规则状态无效')
            if count is None and not error:raise NativeUnavailable('电脑未返回规则统计')
            entry.update(photo_count=None if count is None else _integer(count),error=error,cover_photos=_pictures(cat,grant,library['id'],_ids(row.get('cover_ids'),4),user_id));results.append(entry)
        offset+=limit
        if offset==metadata['count']:position+=1;offset=0
    if _photos_revision(cat,libraries)!=photo_revision or _manifest(cat,libraries)!=manifest:_stale()
    following=_cursor(cat,dict(kind='list',scope=scope,as_of=as_of,position=position,offset=offset,stamp=stamp)) if position<len(libraries) else None
    return dict(results=results,count=sum(v['count'] for v in manifest.values()),next_cursor=following,evaluated_at=as_of)

def photos(cat,grant,user_id,wire,cursor=None,page_size=100):
    page_size=_integer(page_size,1,1000);wire=_integer(wire,1);libraries,scope=_scope(cat,grant,user_id)
    library_id,local=cat.local_id('smart',wire,grant);library=next(lib for lib in libraries if lib['id']==library_id)
    with cat.state() as c:row=c.execute('SELECT source_id FROM smart_keys WHERE library=? AND id=?',(library_id,local)).fetchone()
    if not row:raise PermissionError('规则相册不存在或未授权')
    previous=_read_cursor(cat,cursor,'photos',scope) if cursor else None
    if previous and previous.get('wire')!=wire:raise ValueError('分页游标属于其他相册')
    as_of=previous['as_of'] if previous else int(time.time());offset=_integer(previous.get('offset')) if previous else 0
    manifest=_manifest(cat,[library]);before=_photos_revision(cat,[library])
    reply=call(cat.config,'smart_album_page',dict(library=library_id,source_id=row['source_id'],offset=offset,limit=page_size,as_of=as_of))
    if isinstance(reply,dict) and reply.get('missing') is True:raise FileOperationError('fusion_smart_missing','规则相册已移除，请返回刷新列表',404)
    if not isinstance(reply,dict):raise NativeUnavailable('电脑规则照片响应无效')
    definition=_definition(cat,library,reply.get('definition'));revision=_decimal(reply.get('photo_revision'));count=_integer(reply.get('photo_count'));ids=_ids(reply.get('ids'),page_size)
    if definition['id']!=wire:raise NativeUnavailable('电脑返回了其他规则相册')
    if previous and (previous.get('definition_revision')!=definition['definition_revision'] or previous.get('photo_revision')!=revision):_stale()
    rules=reply['definition'].get('rules')
    if not isinstance(rules,list) or len(rules)!=definition['rule_count']:raise NativeUnavailable('电脑规则条件不完整')
    definition['rules']=rules;items=_pictures(cat,grant,library_id,ids,user_id)
    if offset>count or len(ids)!=min(page_size,count-offset):_stale()
    if _photos_revision(cat,[library])!=before or _manifest(cat,[library])!=manifest:_stale()
    following=_cursor(cat,dict(kind='photos',scope=scope,wire=wire,as_of=as_of,offset=offset+len(ids),definition_revision=definition['definition_revision'],photo_revision=revision)) if offset+len(ids)<count else None
    return dict(album=definition,results=items,photo_count=count,next_cursor=following,evaluated_at=as_of)

def handle(request,cat,grant,user_id,path):
    from django.http import JsonResponse
    if request.method!='GET':return JsonResponse({'detail':'请在电脑资料库中管理规则相册'},status=405)
    cursor=request.GET.get('cursor');size=int(request.GET.get('page_size','10' if path=='/api/smart-albums' else '100'))
    if path=='/api/smart-albums':return JsonResponse(albums(cat,grant,user_id,cursor,size))
    match=re.fullmatch('/api/smart-albums/([0-9]+)',path)
    if match:return JsonResponse(photos(cat,grant,user_id,int(match[1]),cursor,size))
    return JsonResponse({'detail':'规则相册接口不存在'},status=404)
