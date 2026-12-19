"""Native person/face identities and grant-scoped presentation, without another index."""
import base64
import hashlib
import json
import math
import re
import time
import uuid
from contextlib import nullcontext
from pathlib import Path
from fusion_catalog import iso
from fusion_native import call,NativeUnavailable

UNKNOWN='Unknown - Other'

def identifier(value,zero=False):
    if type(value) not in (str,int) or not re.fullmatch('0|[1-9][0-9]{0,15}',str(value)) or not (0 if zero else 1)<=int(value)<=9007199254740991:
        raise ValueError('人物或人脸编号无效')
    return int(value)

class People:
    def __init__(self,cat,grant=None,only_photo=None,connections=None,*,photos=None):
        self.cat=cat;self.grant=grant
        if only_photo is not None:self.photos=[only_photo]
        else:self.photos=cat.photos(grant) if photos is None else photos
        self.faces=[];self.people=[];self.retired=[]
        for library in cat.libraries(grant):
            lib=library['id'];visible={p['id']:p for p in self.photos if p['library']==lib and not p['folder_search_excluded']}
            if not visible:continue
            with nullcontext(connections[lib]) if connections and lib in connections else cat.db(lib) as c:
                present=c.execute("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('persons','faces')").fetchone()[0]
                if present!=2:continue
                persons=[dict(row) for row in c.execute('SELECT p.*,s.incarnation,s.revision,s.updated_at FROM persons p JOIN fusion_person_state s ON s.person_id=p.id ORDER BY p.id')]
                query='SELECT f.id,f.file_id,f.bbox,f.person_id,f.created_at,s.manual,s.ignored,s.deleted,s.incarnation,s.revision,s.updated_at FROM faces f JOIN fusion_face_state s ON s.face_id=f.id'
                faces=[dict(row) for row in c.execute(query+(' WHERE f.file_id=?' if only_photo is not None else '')+' ORDER BY f.id',(only_photo['id'],) if only_photo is not None else ())]
            for row in faces:
                p=visible.get(row['file_id'])
                if p is None:continue
                row.update(library=lib,photo=p,wire=cat.wire_id('face',lib,row['id']))
                row['key']='pfface_'+str(row['wire'])+'_'+self.face_revision(row)[:24]+'.jpg'
                self.faces.append(row)
            for row in persons:
                selected=[f for f in self.faces if f['library']==lib and f['person_id']==row['id'] and not f['deleted']]
                if not selected:
                    selected=[f for f in self.faces if f['library']==lib and f['person_id']==row['id'] and f['deleted']]
                    if not selected:continue
                    row.update(library=lib,wire=cat.wire_id('person',lib,row['id']),faces=selected,cover=selected[0])
                    row['name']=row['name'] or '人物 '+str(row['wire']);self.retired.append(row);continue
                cover=next((f for f in selected if f['id']==row['cover_face_id']),selected[0])
                row.update(library=lib,wire=cat.wire_id('person',lib,row['id']),faces=selected,cover=cover)
                row['name']=row['name'] or '人物 '+str(row['wire']);self.people.append(row)

    @staticmethod
    def face_revision(face):
        photo=face['photo']
        value=[face['incarnation'],face['revision'],face['person_id'],face['bbox'],face['manual'],face['ignored'],face['deleted'],photo['uuid'],photo['size'],photo['modified_at'],photo['width'],photo['height'],photo.get('e_orientation')]
        return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()

    @staticmethod
    def person_revision(person):
        value=[person['incarnation'],person['revision'],person['name'],person['cover_face_id'],sorted((f['wire'],People.face_revision(f)) for f in person['faces'])]
        return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()

    def person(self,wire,deleted=False):
        wire=identifier(wire)
        self.cat.local_id('person',wire,self.grant)
        row=next((p for p in self.people+(self.retired if deleted else []) if p['wire']==int(wire)),None)
        if row is None:raise PermissionError('人物不存在或未授权')
        return row

    def face(self,wire,deleted=False):
        wire=identifier(wire)
        self.cat.local_id('face',wire,self.grant)
        row=next((f for f in self.faces if f['wire']==int(wire) and bool(f['deleted'])==deleted),None)
        if row is None:raise PermissionError('人脸不存在或未授权')
        return row

    def person_wire(self,person):
        cover=person['cover'];return dict(id=person['wire'],name=person['name'],face_url=None if cover['deleted'] else '/media/faces/'+cover['key'],face_count=sum(not f['deleted'] for f in person['faces']),face_photo_url='/media/square_thumbnails_small/'+cover['photo']['image_hash'],video=False,group_ids=[],fusion_revision=self.person_revision(person),fusion_library=next(v['name'] for v in self.cat.libraries(self.grant) if v['id']==person['library']))

    def face_wire(self,face):
        person=next((p for p in self.people+self.retired if p['library']==face['library'] and p['id']==face['person_id']),None)
        # Detector confidence is not identity confidence. The original native
        # clusterer does not persist a calibrated identity probability.
        return dict(id=face['wire'],image='/media/faces/'+face['key'],face_url='/media/faces/'+face['key'],photo=face['photo']['uuid'],photo_image_hash=face['photo']['image_hash'],person=person['wire'] if person else None,person_name=person['name'] if person else UNKNOWN,person_label_probability=1.0 if face['manual'] and person else None,timestamp=iso(face['photo']['taken_date']),fusion_revision=self.face_revision(face))

    @staticmethod
    def box(face):
        value=json.loads(face['bbox'])
        if not isinstance(value,dict) or any(type(value.get(key)) not in (int,float) or not math.isfinite(value[key]) for key in ('x','y','width','height')):raise ValueError('原生人脸位置无效，请在电脑检查此照片的分析结果')
        if value['width']<=0 or value['height']<=0:raise ValueError('原生人脸位置无效')
        return value

    def person_photos(self,wire):
        person=self.person(wire);ids={f['photo']['uuid'] for f in person['faces']};return [p for p in self.photos if p['uuid'] in ids]

    def sync_rows(self):
        return [dict(id=p['wire'],name=p['name'],kind='USER' if any(f['manual'] for f in p['faces']) else 'CLUSTER',face_count=len(p['faces']),cover_photo_hash=p['cover']['key'],effective_cover_hash=p['cover']['key'],last_modified=p['updated_at']*1000) for p in self.people]

    def photo_people(self,photo):
        result=[]
        for f in self.faces:
            if f['photo']['uuid']!=photo['uuid'] or f['deleted']:continue
            value=self.face_wire(f);location=self.location(f)
            if location is None:continue
            result.append(dict(name=value['person_name'],type='user' if f['manual'] else 'cluster' if f['person_id'] else '',probability=value['person_label_probability'] or 0,location=location,face_url=value['face_url'],face_id=value['id']))
        return result

    @staticmethod
    def location(face):
        # New boxes are relative to the upright image processed by the native
        # model. Legacy Lap thumbnail boxes already used catalog dimensions;
        # they must not receive another EXIF transform.
        box=People.box(face);photo=face['photo']
        frame=box.get('coordinate_space')
        if frame=='normalized-upright':w=h=1
        elif frame is None:w=photo['width'];h=photo['height']
        else:return None
        if not w or not h or w<=0 or h<=0:return None
        x=box['x'];y=box['y'];bw=box['width'];bh=box['height']
        if x<0 or y<0 or x+bw>w+.001 or y+bh>h+.001:return None
        return dict(left=x/w,right=min(1,(x+bw)/w),top=y/h,bottom=min(1,(y+bh)/h))

    def thumbnail(self,key):
        match=re.fullmatch(r'pfface_([1-9][0-9]*)_([a-f0-9]{24})\.jpg',key)
        if not match:raise PermissionError('人脸预览编号无效')
        face=self.face(identifier(match[1]))
        if face['key']!=key:raise PermissionError('人脸预览已更新，请刷新')
        cache=Path(self.cat.config['cachePath'])/'faces'/key
        if cache.is_file():
            saved=cache.read_bytes()
            if saved.startswith(b'\xff\xd8') and len(saved)<=150000:return saved
        value=call(self.cat.config,'face_crop',dict(library=face['library'],face_id=face['id'],file_id=face['file_id'],incarnation=face['incarnation'],revision=face['revision']))
        try:data=base64.b64decode(value['image'],validate=True)
        except (ValueError,KeyError,TypeError) as error:raise NativeUnavailable('原生人脸预览格式无效') from error
        if not data.startswith(b'\xff\xd8') or len(data)>150000:raise NativeUnavailable('原生人脸预览无效')
        cache.parent.mkdir(parents=True,exist_ok=True)
        temporary=cache.with_name(cache.name+'.'+uuid.uuid4().hex+'.tmp');temporary.write_bytes(data);temporary.replace(cache)
        return data

def photo_people(cat,photo,grant=None):
    if grant is None:grant={'libraries':json.dumps([photo['library']])}
    return People(cat,grant,only_photo=photo).photo_people(photo)

def photos_page(cat,grant,user_id,wire,cursor=None,page_size=100):
    # Reuse the existing signed, time-bounded, account-scoped paging mechanism.
    from fusion_smart import _scope,_cursor,_read_cursor,_digest,_photos_revision
    from fusion_file_plan import FileOperationError
    wire=identifier(wire)
    if type(page_size) is not int or not 1<=page_size<=100:raise ValueError('人物照片每页最多 100 张')
    libraries,scope=_scope(cat,grant,user_id)
    try:previous=_read_cursor(cat,cursor,'person_photos',scope) if cursor else None
    except (ValueError,FileOperationError) as error:raise FileOperationError('fusion_people_changed','人物照片分页已失效，请刷新',409) from error
    if previous and previous.get('wire')!=wire:raise ValueError('分页游标属于其他人物')
    before=_photos_revision(cat,libraries);data=People(cat,grant);person=data.person(wire);photos=data.person_photos(wire)
    stamp=_digest([People.person_revision(person),[(p['uuid'],p['version']) for p in photos]])
    if previous and previous.get('stamp')!=stamp:raise FileOperationError('fusion_people_changed','人物或照片已更改，请刷新后继续',409)
    offset=previous.get('offset',0) if previous else 0
    if type(offset) is not int or not 0<=offset<=len(photos):raise ValueError('人物照片分页无效')
    as_of=previous['as_of'] if previous else int(time.time())
    selected=photos[offset:offset+page_size]
    if _photos_revision(cat,libraries)!=before:raise FileOperationError('fusion_people_changed','图库已更改，请刷新后继续',409)
    following=_cursor(cat,dict(kind='person_photos',scope=scope,wire=wire,as_of=as_of,offset=offset+len(selected),stamp=stamp)) if offset+len(selected)<len(photos) else None
    return dict(person=data.person_wire(person),results=[cat.pig(p,user_id) for p in selected],photo_count=len(photos),next_cursor=following,evaluated_at=as_of)

def handle(request,cat,grant,user_id,path,paginate):
    from django.http import JsonResponse
    if request.method!='GET':
        from fusion_people_edits import change
        result=change(cat,grant,user_id,path,request.method,json.loads(request.body or b'{}'))
        return JsonResponse(result)
    photos=re.fullmatch('/api/persons/([1-9][0-9]*)/photos',path)
    if photos:return JsonResponse(photos_page(cat,grant,user_id,identifier(photos[1]),request.GET.get('cursor'),int(request.GET.get('page_size','100'))))
    data=People(cat,grant)
    if path=='/api/persons':return JsonResponse(paginate(request,[data.person_wire(p) for p in data.people]))
    match=re.fullmatch('/api/persons/([1-9][0-9]*)',path)
    if match:return JsonResponse(data.person_wire(data.person(identifier(match[1]))))
    if path=='/api/faces/incomplete':
        deleted=request.GET.get('deleted','false');inferred=request.GET.get('inferred','false')
        if deleted not in ('true','false') or inferred not in ('true','false'):raise ValueError('人脸筛选无效')
        rows=[f for f in data.faces if bool(f['deleted'])==(deleted=='true') and (inferred!='true' or (f['person_id'] is not None and not f['manual'] and not f['ignored']))]
        values=[]
        for p in data.people+data.retired:
            selected=[f for f in rows if f['library']==p['library'] and f['person_id']==p['id']]
            if selected:values.append(dict(id=p['wire'],name=p['name'],kind='USER' if any(f['manual'] for f in selected) else 'CLUSTER',face_count=len(selected)))
        values.append(dict(id=0,name=UNKNOWN,kind=UNKNOWN,face_count=sum(not f['person_id'] for f in rows)))
        return JsonResponse(values,safe=False)
    if path=='/api/faces':
        person=request.GET.get('person','0');inferred=request.GET.get('inferred','false');deleted=request.GET.get('deleted','false')
        person=identifier(person,True)
        if inferred not in ('true','false') or deleted not in ('true','false') or request.GET.get('order_by','confidence') not in ('confidence','date'):raise ValueError('人脸筛选无效')
        if request.GET.get('analysis_method') not in (None,'clustering'):raise ValueError('当前共享的是电脑的人物聚类结果')
        if request.GET.get('min_confidence') not in (None,'0','0.0'):raise ValueError('此聚类没有经过校准的人物置信度，请取消置信度筛选')
        chosen=None if person==0 else data.person(person,deleted=='true')
        rows=[f for f in data.faces if bool(f['deleted'])==(deleted=='true')]
        if inferred=='true':rows=[f for f in rows if f['person_id'] is not None and not f['manual'] and not f['ignored']]
        elif chosen is None:rows=[f for f in rows if f['person_id'] is None]
        if chosen is not None:rows=[f for f in rows if f['library']==chosen['library'] and f['person_id']==chosen['id']]
        if request.GET.get('order_by','confidence')=='date':rows.sort(key=lambda f:(f['photo']['taken_date'] or 0,f['wire']),reverse=True)
        else:rows.sort(key=lambda f:f['wire'])
        return JsonResponse(paginate(request,[data.face_wire(f) for f in rows]))
    return JsonResponse({'detail':'人物接口不存在'},status=404)
