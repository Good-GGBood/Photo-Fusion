"""Expose already saved native event collections through the LP event contract.

The desktop's existing gap preview/save workflow remains the generator. Event
membership and titles come from fusion_events/acollections, never an LP photo
scan or a second automatic album model.
"""
import re
from fusion_catalog import iso
from fusion_media import VIDEO

def events(cat,grant=None,*,photos=None):
    visible=cat.photos(grant) if photos is None else photos
    result=[]
    for library in cat.libraries(grant):
        lib=library['id']
        with cat.db(lib) as c:
            if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='fusion_events'").fetchone():continue
            for row in c.execute('''SELECT DISTINCT a.id,a.name,a.created_at,a.updated_at FROM fusion_events e
                JOIN acollections a ON a.id=e.collection_id ORDER BY a.id'''):
                ids={r[0] for r in c.execute('SELECT file_id FROM acollections_files WHERE collection_id=?',(row['id'],))}
                items=[p for p in visible if p['library']==lib and p['id'] in ids and not p['folder_search_excluded']]
                dates=[p['taken_date'] if p['taken_date'] is not None else p['created_at'] for p in items if p['taken_date'] is not None or p['created_at'] is not None]
                result.append(dict(id=cat.wire_id('event',lib,row['id']),title=row['name'],items=items,
                    timestamp=min(dates) if dates else row['created_at'] or 1,created_at=row['created_at'] or 1,updated_at=row['updated_at'] or 0))
    return sorted(result,key=lambda event:(-event['timestamp'],event['id']))

def summary(event):
    first=event['items'][0] if event['items'] else None
    return dict(id=event['id'],title=event['title'],title_parts=None,timestamp=iso(event['timestamp']),
        start=iso(min((p['taken_date'] for p in event['items'] if p['taken_date'] is not None),default=0)),
        photos=dict(image_hash=first['image_hash'] if first else '',video=bool(first and first['file_type']==VIDEO)),photo_count=len(event['items']),favorited=False)

def detail(cat,event,user_id):
    photos=[]
    for p in event['items']:
        pig=cat.pig(p,user_id)
        photos.append(dict(id=p['uuid'],image_hash=p['image_hash'],square_thumbnail='/media/square_thumbnails_small/'+p['image_hash'],exif_timestamp=iso(p['taken_date']) or '',exif_gps_lat=p['gps_latitude'],exif_gps_lon=p['gps_longitude'],rating=pig['rating'],geolocation_json={},public=False,video=p['file_type']==VIDEO,aspectRatio=pig['aspectRatio'],video_length=pig['video_length']))
    return dict(id=event['id'],title=event['title'],title_parts=None,favorited=False,timestamp=iso(event['timestamp']),created_on=iso(event['created_at']),gps_lat=None,gps_lon=None,people=[],photos=photos,cover_photo=None)

def sync_rows(cat,grant):
    return [dict(id=e['id'],title=e['title'],timestamp=e['timestamp']*1000,favorited=False,photo_count=len(e['items']),cover_hash=e['items'][0]['image_hash'] if e['items'] else None,last_modified=e['updated_at']*1000,photo_ids=[p['uuid'] for p in e['items']]) for e in events(cat,grant)]

def handle(request,cat,grant,user_id,path):
    from django.http import JsonResponse
    if request.method!='GET':return JsonResponse({'detail':'事件相册由电脑整理中心生成，标题和成员可在电脑收藏集中管理'},status=405)
    if path=='/api/albums/auto/list':return JsonResponse({'results':[summary(e) for e in events(cat,grant)]})
    match=re.fullmatch('/api/albums/auto/([0-9]+)',path)
    if match:
        wire=int(match[1]);cat.local_id('event',wire,grant)
        event=next((e for e in events(cat,grant) if e['id']==wire),None)
        if not event:raise PermissionError('事件相册不存在或未授权')
        return JsonResponse(detail(cat,event,user_id))
    return JsonResponse({'detail':'事件相册接口不存在'},status=404)
