"""Native identity/schema/permission tests. Explicit synthetic SQL, not inference or UI E2E."""
from pathlib import Path
import hashlib,importlib.util,json,re,sqlite3,sys,uuid
ROOT=Path(__file__).resolve().parents[1];WORK=ROOT/'work/integration-phase13'/('people-'+uuid.uuid4().hex[:8]);WORK.mkdir(parents=True)
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_people import People
spec=importlib.util.spec_from_file_location('fixture',ROOT/'scripts/test-desktop-host.py');fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
cfg=dict(statePath=str(WORK/'state.db'),currentLibrary='one',cachePath=str(WORK/'cache'),libraries=[],secret=uuid.uuid4().hex)
native=(ROOT/'src-tauri/src/t_sqlite.rs').read_text(encoding='utf-8')
for lib in ['one','two']:
    root=WORK/lib;source=root/'originals';source.mkdir(parents=True);upload=root/'upload';upload.mkdir();db=root/'catalog.db';fixture.database(db,source,upload)
    with sqlite3.connect(db) as c:
        for table in ['persons','faces']:
            statement=re.search(r'"(CREATE TABLE IF NOT EXISTS '+table+r' \(.*?\))"',native,re.S);assert statement,table;c.execute(statement[1])
        c.execute("INSERT INTO persons(id,name,created_at,cover_face_id) VALUES(1,'测试甲',1700000000,1),(2,'测试乙',1700000000,3)")
        for id,file,person in [(1,1,1),(2,2,1),(3,3,2),(4,3,None)]:
            c.execute('INSERT INTO faces(id,file_id,person_id,bbox,created_at) VALUES(?,?,?,?,1700000000)',(id,file,person,json.dumps(dict(x=10,y=20,width=80,height=90,confidence=0.999))))
    cfg['libraries'].append(dict(id=lib,name=lib,database=str(db),uploadPath=str(upload)))
cat=Catalog(cfg);cat.save_grant(7,['one'],'one',True,dict(upload=True,edit=True,delete=False));grant=cat.grant(7);cat.save_grant(9,['one','two'],'one',True,dict(upload=False,edit=False,delete=False));both=cat.grant(9)
before={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in WORK.rglob('*.jpg')};checks=[]
def check(name):checks.append(name);print('PASS '+name,flush=True)
def denied(fn):
    try:fn()
    except PermissionError:return
    raise AssertionError('Expected grant denial')
data=People(cat,grant);assert len(data.people)==2 and len(data.faces)==4;union=People(cat,both);assert len(union.people)==4
a=next(p for p in data.people if p['id']==1);private=next(p for p in union.people if p['library']=='two' and p['id']==1)
assert a['wire']!=private['wire'];denied(lambda:data.person(private['wire']));denied(lambda:data.face(next(f['wire'] for f in union.faces if f['library']=='two')))
check('Native identical local ids remain separate across granted libraries; ungranted person and face reads fail')
person_ids={p['id'] for p in data.person_photos(a['wire'])};assert person_ids=={1,2};summary=data.person_wire(a);assert summary['face_count']==2 and summary['face_url'].startswith('/media/faces/pfface_')
first=next(f for f in data.faces if f['id']==1);assert data.face_wire(first)['person_label_probability'] is None
assert len(data.sync_rows())==2 and all(p['cover_photo_hash'].startswith('pfface_') for p in data.sync_rows())
check('Native membership, per-face crops and sync rows use the same person/face/photo identities without claiming detector confidence as identity confidence')
photo=next(p for p in cat.photos(grant) if p['id']==1);detail=cat.detail(photo,7);assert detail['people'][0]['face_id']==first['wire'] and detail['people'][0]['name']=='测试甲'
other=next(p for p in cat.photos(both) if p['library']=='two' and p['id']==1);assert cat.detail(other,9)['people'][0]['face_id']!=first['wire']
check('Photo detail resolves its actual library even when the desktop current library is different')
old_person=data.person_wire(a)['fusion_revision'];old_face=data.face_wire(first)['fusion_revision'];old_file_version=photo['version']
with cat.db('one',True) as c:c.execute("UPDATE persons SET name='电脑改名' WHERE id=1")
renamed=People(cat,grant);a2=renamed.person(a['wire']);assert a2['name']=='电脑改名' and renamed.person_wire(a2)['fusion_revision']!=old_person
assert next(p for p in cat.photos(grant) if p['id']==1)['version']>old_file_version
assert renamed.face_wire(next(f for f in renamed.faces if f['id']==1))['fusion_revision']==old_face
check('A native rename keeps wire ids, updates person snapshots and photo delta versions without invalidating unrelated face geometry')
cat.set_state([photo],'hidden',True);hidden=People(cat,grant);visible_a=hidden.person(a['wire']);assert len(visible_a['faces'])==1 and visible_a['cover']['id']==2
denied(lambda:hidden.face(first['wire']));cache=Path(cfg['cachePath'])/'faces'/first['key'];cache.parent.mkdir(parents=True,exist_ok=True);cache.write_bytes(b'\xff\xd8synthetic cache permission fixture');denied(lambda:hidden.thumbnail(first['key']))
check('Hidden faces cannot be read through known ids or cached crop keys; person cover falls back to an authorized visible face')
cat.set_state([photo],'hidden',False)
with cat.db('one',True) as c:c.execute('UPDATE fusion_face_state SET manual=1 WHERE face_id=2');c.execute('UPDATE fusion_face_state SET ignored=1 WHERE face_id=4')
reviewed=People(cat,grant);face=next(f for f in reviewed.faces if f['id']==2);assert reviewed.face_wire(face)['person_label_probability']==1
assert next(row for row in reviewed.sync_rows() if row['id']==a['wire'])['kind']=='USER'
with cat.db('one',True) as c:c.execute('UPDATE fusion_face_state SET deleted=1 WHERE face_id=1')
deleted=People(cat,grant);denied(lambda:deleted.face(first['wire']));assert all(p['face_id']!=first['wire'] for p in deleted.photo_people(photo))
check('Manual labels and soft-deleted detections propagate through native metadata and photo people')
from fusion_people_edits import change
from fusion_file_plan import FileOperationError
from fusion_conflicts import MetadataConflict

def failed(fn,kind=FileOperationError):
    try:fn()
    except kind:return
    raise AssertionError('Expected protected operation failure')

with cat.db('one',True) as c:c.execute('UPDATE fusion_face_state SET deleted=0 WHERE face_id=1')
data=People(cat,grant);a=data.person(a['wire']);b=next(p for p in data.people if p['id']==2);f4=next(f for f in data.faces if f['id']==4)
edit='/api/persons/'+str(a['wire'])
request=dict(newPersonName='统一姓名',fusion_operation_id='people-rename-'+uuid.uuid4().hex,fusion_preconditions=dict(persons={str(a['wire']):People.person_revision(a)}))
assert change(cat,grant,7,edit,'PATCH',request)['status']
assert change(cat,grant,7,edit,'PATCH',request)['status']
failed(lambda:change(cat,grant,7,edit,'PATCH',dict(request,newPersonName='不能覆盖')))
failed(lambda:change(cat,grant,7,edit,'PATCH',dict(newPersonName='旧页面覆盖',fusion_preconditions=request['fusion_preconditions'])))
failed(lambda:change(cat,grant,7,edit,'PATCH',dict(newPersonName='离线旧值',fusion_base_name='更早的名称')),MetadataConflict)
denied(lambda:change(cat,both,9,edit,'PATCH',dict(newPersonName='只读不能改')))
check('Person rename guards stale reviews and offline base names, denies read-only users and replays a durable successful operation exactly')

data=People(cat,grant);f4=data.face(f4['wire']);rev=People.face_revision(f4)
bad=dict(face_ids=[f4['wire']],person_name='统一姓名',person_id=private['wire'])
denied(lambda:change(cat,grant,7,'/api/labelfaces','POST',bad))
failed(lambda:change(cat,grant,7,'/api/labelfaces','POST',dict(face_ids=[f4['wire']],person_name=b['name'],person_id=b['wire'])))
assert People.face_revision(People(cat,grant).face(f4['wire']))==rev
label=dict(face_ids=[f4['wire']],person_name='新人物',fusion_operation_id='people-label-'+uuid.uuid4().hex,fusion_preconditions=dict(faces={str(f4['wire']):rev}))
response=change(cat,grant,7,'/api/labelfaces','POST',label);assert response['updated'][0]['person_name']=='新人物'
created=response['updated'][0]['person'];assert created not in (a['wire'],b['wire']);assert change(cat,grant,7,'/api/labelfaces','POST',label)==response
assert People(cat,grant).face(f4['wire'])['manual']==1
check('Face review uses authorized explicit identities, rejects same-photo double assignment and atomically creates one person across a lost-response retry')

data=People(cat,grant);f4=data.face(f4['wire']);reject=dict(face_ids=[f4['wire']],person_name='Unknown - Other',fusion_preconditions=dict(faces={str(f4['wire']):People.face_revision(f4)}))
change(cat,grant,7,'/api/labelfaces','POST',reject);rejected=People(cat,grant).face(f4['wire']);assert rejected['person_id'] is None and rejected['manual'] and rejected['ignored']
failed(lambda:change(cat,grant,7,'/api/labelfaces','POST',reject))
deleting=dict(face_ids=[f4['wire']],fusion_operation_id='people-delete-'+uuid.uuid4().hex,fusion_preconditions=dict(faces={str(f4['wire']):People.face_revision(rejected)}))
result=change(cat,grant,7,'/api/deletefaces','POST',deleting);assert result['deleted_ids']==[f4['wire']];assert change(cat,grant,7,'/api/deletefaces','POST',deleting)==result
data=People(cat,grant);gone=data.face(f4['wire'],True);denied(lambda:data.face(f4['wire']))
change(cat,grant,7,'/api/restore-faces','POST',dict(face_ids=[f4['wire']],fusion_preconditions=dict(faces={str(f4['wire']):People.face_revision(gone)})))
assert People(cat,grant).face(f4['wire'])['ignored']
check('Rejection remains pinned unknown; deleting and restoring a detection preserves that review without allowing stale re-review')

data=People(cat,grant);a=data.person(a['wire']);b=data.person(b['wire'])
merge=dict(person=b['wire'],fusion_operation_id='people-merge-'+uuid.uuid4().hex,fusion_preconditions=dict(persons={str(p['wire']):People.person_revision(p) for p in (a,b)}))
result=change(cat,grant,7,edit+'/merge','POST',merge);assert result==dict(moved=1,photo_count=1,write_queued=False)
assert change(cat,grant,7,edit+'/merge','POST',merge)==result
data=People(cat,grant);denied(lambda:data.person(b['wire']));assert len(data.person(a['wire'])['faces'])==3
with cat.db('one') as c:assert c.execute('SELECT name FROM persons WHERE id=1').fetchone()[0]=='统一姓名'
cat.set_state([photo],'hidden',True)
denied(lambda:change(cat,grant,7,edit+'/merge','POST',merge))
denied(lambda:change(cat,grant,7,'/api/deletefaces','POST',dict(face_ids=[first['wire']])) )
cat.set_state([photo],'hidden',False)
check('Merging preserves the chosen native person and name, moves memberships once and rechecks visibility before replaying receipts')

data=People(cat,grant);a=data.person(a['wire']);request=dict(photo_ids=[photo['uuid']],fusion_preconditions=dict(persons={str(a['wire']):People.person_revision(a)}))
removed=change(cat,grant,7,edit+'/remove-photos','POST',request);assert removed['removed']==1 and removed['photo_count']==1
assert People(cat,grant).face(first['wire'])['ignored'] and photo['uuid'] not in {p['uuid'] for p in People(cat,grant).person_photos(a['wire'])}
check('Removing a photo from a person updates the same native membership and pins its detection unknown')
from fusion_people import photos_page
data=People(cat,grant);a=data.person(a['wire']);first_page=photos_page(cat,grant,7,a['wire'],page_size=1);assert first_page['photo_count']==2 and len(first_page['results'])==1 and first_page['next_cursor']
last_page=photos_page(cat,grant,7,a['wire'],first_page['next_cursor'],1);assert last_page['next_cursor'] is None and first_page['results'][0]['id']!=last_page['results'][0]['id']
failed(lambda:photos_page(cat,grant,8,a['wire'],first_page['next_cursor'],1))
with cat.db('one',True) as c:c.execute("UPDATE persons SET name='分页期间改名' WHERE id=?",(a['id'],))
failed(lambda:photos_page(cat,grant,7,a['wire'],first_page['next_cursor'],1))
check('Person photo paging is bounded, signed and account-scoped; concurrent membership/name changes reject continuation')
expected=[[.1,.1,.4,.3],[.6,.1,.9,.3],[.6,.7,.9,.9],[.1,.7,.4,.9],[.1,.1,.3,.4],[.7,.1,.9,.4],[.7,.6,.9,.9],[.1,.6,.3,.9]]
for orientation in range(1,9):
    box=dict(bbox=json.dumps(dict(coordinate_space='normalized-upright',x=.1,y=.2,width=.3,height=.4)),photo=dict(width=512,height=600,e_orientation=orientation))
    result=People.location(box);actual=[result[k] for k in ('left','top','right','bottom')];assert all(abs(a-b)<1e-6 for a,b in zip(actual,[.1,.2,.4,.6]))
    legacy=dict(bbox=json.dumps(dict(x=10,y=20,width=30,height=40)),photo=dict(width=100,height=200,e_orientation=orientation))
    assert People.location(legacy)==dict(left=.1,right=.4,top=.1,bottom=.3)
check('Normalized upright face rectangles are independent of all eight EXIF metadata orientations; legacy thumbnail rectangles retain their catalog frame without a second rotation')
with cat.db('one',True) as c:
    c.execute("UPDATE persons SET name='重名人物' WHERE id=1")
    duplicate=c.execute("INSERT INTO persons(name,created_at) VALUES('重名人物',1700000000)").lastrowid
    c.execute('INSERT INTO faces(file_id,person_id,bbox,created_at) VALUES(?,?,?,1700000000)',(1,duplicate,json.dumps(dict(x=30,y=10,width=20,height=40))))
data=People(cat,grant);face=data.face(first['wire']);a=data.person(a['wire'])
failed(lambda:change(cat,grant,7,'/api/labelfaces','POST',dict(face_ids=[first['wire']],person_name='重名人物')))
change(cat,grant,7,'/api/labelfaces','POST',dict(face_ids=[first['wire']],person_name='重名人物',person_id=a['wire'],fusion_preconditions=dict(faces={str(first['wire']):People.face_revision(face)},persons={str(a['wire']):People.person_revision(a)})))
assert People(cat,grant).face(first['wire'])['person_id']==a['id']
check('Ambiguous same-name people require a visible explicit identity and both displayed review proofs')
assert before=={str(p):hashlib.sha256(Path(p).read_bytes()).hexdigest() for p in before}
check('Identity and metadata tests leave all generated original image bytes unchanged')
(ROOT/'work/integration-phase13/people-sql-report.json').write_text(json.dumps(dict(passed=True,checks=checks,scope='Real native table DDL and SQLite with explicit synthetic face rows; no real-model, HTTP, crop-inference or UI E2E claim'),ensure_ascii=False,indent=2),encoding='utf-8')
