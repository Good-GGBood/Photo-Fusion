"""LibrePhotos mutation contracts over the authoritative Photo Fusion tables.

Endpoint shapes reuse the pinned MIT api-client; passwords/accounts remain local.
"""
import json
import re
from django.http import HttpResponse, JsonResponse
from fusion_permissions import permit


def data(request):
    value=json.loads(request.body or b'{}')
    if not isinstance(value,dict):raise ValueError('请求应为对象')
    return value


def select_photos(cat,grant,value,key='image_hashes'):
    if value.get('select_all'):
        query=value.get('query') or {}
        if set(query)-{'favorite','hidden','in_trashcan','search'}:raise ValueError('此筛选暂不支持批量操作，请选择具体照片')
        photos=cat.photos(grant,True)
        for name,column in [('favorite','is_favorite'),('hidden','hidden'),('in_trashcan','trashed')]:
            if name in query:photos=[p for p in photos if bool(p[column])==bool(query[name])]
        if query.get('search'):
            term=str(query['search']).casefold();photos=[p for p in photos if term in (' '.join([p['name'],p['comments'] or '',*p['tags']])).casefold()]
        excluded=set(value.get('excluded_hashes') or [])
        return [p for p in photos if p['image_hash'] not in excluded and p['uuid'] not in excluded]
    chosen=value.get(key)
    if not isinstance(chosen,list) or not 1<=len(chosen)<=500:raise ValueError('请选择 1 至 500 张照片')
    return list({p['uuid']:p for p in [cat.photo(x,grant) for x in chosen]}.values())


def tag_value(cat,grant,wire):
    tag=next((t for t in cat.tags(grant) if t['id']==wire),None)
    if not tag:raise PermissionError('标签不存在或未授权')
    return {k:tag[k] for k in ('id','name','photo_count')}


def tag_route(request,cat,grant,user,path):
    match=re.fullmatch(r'/api/tags(?:/(\d+)(?:/(add|remove|merge))?)?',path)
    if not match:return None
    wire=int(match[1]) if match[1] else None;action=match[2]
    if request.method=='GET':
        if wire:
            tag=next((t for t in cat.tags(grant) if t['id']==wire),None)
            if not tag:raise PermissionError('标签不存在或未授权')
            return JsonResponse({'results':dict(id=wire,name=tag['name'],grouped_photos=cat.groups(tag['items'],user.id))})
        tags=cat.tags(grant)
        if request.GET.get('photo'):
            photo=cat.photo(request.GET['photo'],grant)
            tags=[t for t in tags if t['name'] in photo['tags'] and cat.local_id('tag',t['id'],grant)[0]==photo['library']]
        size=max(1,min(1000,int(request.GET.get('page_size','100'))));page=max(1,int(request.GET.get('page','1')))
        rows=[{k:v for k,v in t.items() if k!='items'} for t in tags]
        query=request.GET.copy();query['page']=page+1
        return JsonResponse(dict(count=len(rows),next=request.path+'?'+query.urlencode() if len(rows)>page*size else None,previous=None,results=rows[(page-1)*size:page*size]))
    permit(grant,'edit');value={} if request.method=='DELETE' else data(request)
    if wire is None:
        if request.method!='POST':return JsonResponse({'detail':'不支持此标签操作'},status=405)
        lib=grant['upload_library'] if grant else cat.config['currentLibrary'];local=None
    else:lib,local=cat.local_id('tag',wire,grant)
    with cat.db(lib,True) as c:
        if wire is None or request.method=='PATCH':
            name=value.get('name','')
            if not isinstance(name,str) or not name.strip() or len(name)>150:raise ValueError('请填写有效的标签名')
            name=name.strip()
            if wire:
                c.execute('UPDATE atags SET name=? WHERE id=?',(name,local))
            else:
                old=c.execute('SELECT id FROM atags WHERE name=?',(name,)).fetchone()
                if old:local=old[0]
                elif 'group_id' in {r[1] for r in c.execute('PRAGMA table_info(atags)')}:
                    group=c.execute('SELECT id FROM atag_groups ORDER BY is_default DESC,id LIMIT 1').fetchone()
                    if not group:raise ValueError('请先在电脑建立标签分组')
                    local=c.execute('INSERT INTO atags(name,group_id) VALUES (?,?)',(name,group[0])).lastrowid
                else:local=c.execute('INSERT INTO atags(name) VALUES (?)',(name,)).lastrowid
                wire=cat.wire_id('tag',lib,local)
        elif request.method=='DELETE':
            affected=[r[0] for r in c.execute('SELECT file_id FROM afile_tags WHERE tag_id=?',(local,))]
            c.execute('DELETE FROM afile_tags WHERE tag_id=?',(local,));c.execute('DELETE FROM atags WHERE id=?',(local,))
            for file_id in affected:c.execute('UPDATE afiles SET has_tags=EXISTS(SELECT 1 FROM afile_tags WHERE file_id=?) WHERE id=?',(file_id,file_id))
            cat.changed();return HttpResponse(status=204)
        elif request.method=='POST' and action in ('add','remove','merge'):
            if action=='merge':
                source_lib,source=cat.local_id('tag',value['tag'],grant)
                if source_lib!=lib or source==local:raise ValueError('只能合并同一图库的不同标签')
                affected=[r[0] for r in c.execute('SELECT file_id FROM afile_tags WHERE tag_id=?',(source,))]
                c.execute('INSERT OR IGNORE INTO afile_tags SELECT file_id,? FROM afile_tags WHERE tag_id=?',(local,source))
                c.execute('DELETE FROM afile_tags WHERE tag_id=?',(source,));c.execute('DELETE FROM atags WHERE id=?',(source,))
            else:
                photos=select_photos(cat,grant,value,'photos')
                if any(p['library']!=lib for p in photos):raise ValueError('标签和照片必须属于同一图库')
                affected=[p['id'] for p in photos]
                for file_id in affected:
                    if action=='add':c.execute('INSERT OR IGNORE INTO afile_tags(file_id,tag_id) VALUES (?,?)',(file_id,local))
                    else:c.execute('DELETE FROM afile_tags WHERE file_id=? AND tag_id=?',(file_id,local))
            for file_id in affected:c.execute('UPDATE afiles SET has_tags=EXISTS(SELECT 1 FROM afile_tags WHERE file_id=?) WHERE id=?',(file_id,file_id))
        else:return JsonResponse({'detail':'不支持此标签操作'},status=405)
    cat.changed();return JsonResponse(tag_value(cat,grant,wire))
