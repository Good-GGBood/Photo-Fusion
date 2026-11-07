"""Bounded share presentations. Never expose native paths or raw photo hashes."""
import time
from fusion_catalog import iso
from fusion_shares import FLAGS, conflict
from fusion_smart import _cursor, _read_cursor, _digest

def list_page(sharing,user_id,desktop,tab,cursor=None,page_size=30):
    if type(page_size) is not int or not 1<=page_size<=100:raise ValueError('每页分享最多 100 项')
    scope=_digest([user_id,desktop,tab,sharing.cat.config['currentLibrary'] if desktop else sharing.authority(user_id,False)])
    previous=_read_cursor(sharing.cat,cursor,'share_list',scope) if cursor else None
    values=sharing.listing(user_id,desktop,tab);stamp=_digest(values)
    if previous and previous.get('stamp')!=stamp:conflict('分享列表已变化，请刷新')
    offset=previous.get('offset',0) if previous else 0
    if type(offset) is not int or not 0<=offset<=len(values):raise ValueError('分享分页无效')
    now=previous['as_of'] if previous else int(time.time());end=offset+page_size
    next_cursor=_cursor(sharing.cat,dict(kind='share_list',scope=scope,as_of=now,stamp=stamp,offset=end)) if end<len(values) else None
    return dict(results=values[offset:end],count=len(values),next_cursor=next_cursor,evaluated_at=now)

def info(sharing,row,photos):
    return dict(id=row['id'],revision=str(row['revision']),title=row['title'],mode=row['mode'],photo_count=len(photos),dynamic=row['source']=='album',expires_at=iso(row['expires_at']),**{key:bool(row[key]) for key in FLAGS})

def picture(sharing,row,p):
    key=sharing.photo_key(row,p);base='/api/public/fusion-shares/'+row['slug']+'/media/'+key+'/'
    motion=bool(p['live_photo_video_id'] or p['motion_photo_offset'])
    value=dict(id=key,aspect_ratio=(p['width'] or 1)/(p['height'] or 1),video=p['file_type']==2,motion=motion,thumbnail_url=base+'thumbnail/',preview_url=base+'preview/',video_url=base+'video/' if p['file_type']==2 else None,motion_url=base+'motion/' if motion else None,download_url=base+'download/' if row['can_download'] else None,motion_download_url=base+'motion-download/' if motion and row['can_download'] else None,timestamp=iso(p['taken_date']) if row['share_timestamps'] else None,caption=(p['comments'] or p['e_description'] or '') if row['share_captions'] else '',location=p['geo_name'] or '' if row['share_location'] else '',latitude=p['gps_latitude'] if row['share_location'] else None,longitude=p['gps_longitude'] if row['share_location'] else None,names=[])
    if row['share_camera_info']:
        value['camera']=' '.join(filter(None,[p['e_make'],p['e_model']]))
        value['lens']=p['e_lens_model'] or ''
    if row['share_faces']:
        from fusion_people import photo_people, UNKNOWN
        value['names']=list(dict.fromkeys(f['name'] for f in photo_people(sharing.cat,p) if f['name'] and f['name']!=UNKNOWN))
    return value

def photos_page(sharing,row,photos,principal,cursor=None,page_size=100):
    if type(page_size) is not int or not 1<=page_size<=100:raise ValueError('每页分享照片最多 100 张')
    authority=sharing.source_authority(row)
    scope=_digest([row['id'],row['revision'],row['nonce'],principal,authority])
    previous=_read_cursor(sharing.cat,cursor,'share_photos',scope) if cursor else None
    stamp=_digest([(p['id'],p['incarnation'],p['version']) for p in photos])
    if previous and previous.get('stamp')!=stamp:conflict('分享中的照片已变化，请刷新')
    offset=previous.get('offset',0) if previous else 0
    if type(offset) is not int or not 0<=offset<=len(photos):raise ValueError('分享照片分页无效')
    now=previous['as_of'] if previous else int(time.time());end=offset+page_size
    cursor=_cursor(sharing.cat,dict(kind='share_photos',scope=scope,as_of=now,stamp=stamp,offset=end)) if end<len(photos) else None
    return dict(share=info(sharing,row,photos),results=[picture(sharing,row,p) for p in photos[offset:end]],photo_count=len(photos),next_cursor=cursor,evaluated_at=now)
