"""Real native table definitions/SQLite share references. Not HTTP or UI E2E."""
from pathlib import Path
import hashlib,importlib.util,json,secrets,sys,uuid
ROOT=Path(__file__).resolve().parents[1];WORK=ROOT/'work/integration-phase14'/('shares-'+uuid.uuid4().hex[:8]);WORK.mkdir(parents=True)
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_shares import Sharing
from fusion_share_changes import change
from fusion_share_views import photos_page,picture,list_page
from fusion_file_plan import FileOperationError
spec=importlib.util.spec_from_file_location('fixture',ROOT/'scripts/test-desktop-host.py');fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
cfg=dict(secret=secrets.token_hex(32),statePath=str(WORK/'state.db'),currentLibrary='one',enabled=True,cachePath=str(WORK/'cache'),libraries=[])
for lib in ('one','two'):
    root=WORK/lib;source=root/'originals';upload=root/'upload';source.mkdir(parents=True);upload.mkdir();db=root/'catalog.db';fixture.database(db,source,upload)
    cfg['libraries'].append(dict(id=lib,name=lib,database=str(db),uploadPath=str(upload),uploadView=str(upload.parent)))
cat=Catalog(cfg);users={id:dict(id=id,username='qa'+str(id),first_name='',last_name='') for id in (7,8,9)}
for user,lib,share in [(7,'one',True),(8,'two',False),(9,'one',False)]:cat.save_grant(user,[lib],lib,True,dict(upload=False,edit=False,delete=False,share=share))
s=Sharing(cat,users.get);checks=[];originals={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in WORK.rglob('*.jpg')}
def passed(value):checks.append(value);print('PASS '+value,flush=True)
def fails(fn,kind=PermissionError):
    try:fn()
    except kind:return
    raise AssertionError('Expected '+kind.__name__)
def create(body,actor=7,desktop=False):
    p=s.preview(body,actor,desktop);return s.create(dict(body,preview_token=p['preview_token'],operation_id='share-test-'+uuid.uuid4().hex),actor,desktop)
photos=cat.photos(cat.grant(7));body=dict(mode='link',photos=[p['uuid'] for p in photos[:2]],title='Selected native pictures')
preview=s.preview(body,7,False);request=dict(body,preview_token=preview['preview_token'],operation_id='share-create-'+uuid.uuid4().hex);link=s.create(request,7,False)
assert link['photo_count']==2 and link['status']=='active' and not link['can_download'];assert s.create(request,7,False)==link
row,shared=s.public(link['path'].split('/')[-1]);assert {p['uuid'] for p in shared}==set(body['photos'])
with cat.state() as c:assert c.execute('SELECT COUNT(*) FROM shares').fetchone()[0]==1 and c.execute('SELECT COUNT(*) FROM share_members').fetchone()[0]==2
passed('Selected native photos create one durable idempotent share with authorization references only')
fails(lambda:create(dict(body,photos=[cat.photos({'libraries':'["two"]'})[0]['uuid']])))
fails(lambda:create(body,9));fails(lambda:s.get(link['id'],8));fails(lambda:change(s,link['id'],8,False,dict(action='revoke',revision=link['revision'],operation_id='wrong-owner-'+uuid.uuid4().hex)))
received=create(dict(body,mode='account',recipient_id=8));assert len(s.listing(8,False,'with_me'))==1 and len(s.listing(9,False,'with_me'))==0
assert cat.photos(cat.grant(8))[0]['library']=='two';fails(lambda:cat.photo(photos[0]['uuid'],cat.grant(8)))
passed('Creation and owner management require the separate share permission; a recipient gets references without a global library grant')
wire=picture(s,row,shared[0]);encoded=json.dumps(wire);assert all(p['path'] not in encoded for p in shared);assert all(p['image_hash'] not in encoded for p in shared);assert wire['latitude'] is None and not wire['caption'] and not wire['names'] and wire['download_url'] is None
assert all(key not in wire for key in ('file_name','image_hash','face_id','camera'))
passed('Public photo presentation uses share-scoped opaque media keys with private metadata and original downloads off by default')
page=photos_page(s,row,shared,'guest',page_size=1);assert len(page['results'])==1 and page['next_cursor'];last=photos_page(s,row,shared,'guest',page['next_cursor'],1);assert not last['next_cursor'] and page['results'][0]['id']!=last['results'][0]['id']
fails(lambda:photos_page(s,row,shared,'another-session',page['next_cursor'],1),ValueError)
cat.set_state([shared[0]],'hidden',True);_,visible=s.public(row['slug']);assert len(visible)==1;fails(lambda:photos_page(s,row,visible,'guest',page['next_cursor'],1),FileOperationError)
cat.set_state([shared[0]],'hidden',False)
passed('Bounded signed photo pages reject another viewer and native membership changes; hidden/restored rows update the same share')
stale=s.preview(body,7,False)
with cat.db('one',True) as c:c.execute('UPDATE afiles SET is_favorite=1-is_favorite WHERE id=?',(photos[0]['id'],))
fails(lambda:s.create(dict(body,preview_token=stale['preview_token'],operation_id='stale-share-'+uuid.uuid4().hex),7,False),FileOperationError)
passed('A native photo change between preview and create rejects the stale authorization plan')
update=dict(action='update',revision=link['revision'],title='New share title',share_captions=True,operation_id='share-update-'+uuid.uuid4().hex);edited=change(s,link['id'],7,False,update);assert edited['title']=='New share title' and edited['share_captions'];assert change(s,link['id'],7,False,update)==edited
fails(lambda:change(s,link['id'],7,False,dict(update,operation_id='conflicting-update-'+uuid.uuid4().hex)),FileOperationError)
rotated=change(s,link['id'],7,False,dict(action='rotate',revision=edited['revision'],operation_id='share-rotate-'+uuid.uuid4().hex));assert rotated['path']!=edited['path'];fails(lambda:s.public(row['slug']))
new_slug=rotated['path'].split('/')[-1];revoked=change(s,link['id'],7,False,dict(action='revoke',revision=rotated['revision'],operation_id='share-revoke-'+uuid.uuid4().hex));assert revoked['status']=='revoked' and revoked['path'] is None;fails(lambda:s.public(new_slug))
reissued=change(s,link['id'],7,False,dict(action='rotate',revision=revoked['revision'],operation_id='share-reissue-'+uuid.uuid4().hex));assert reissued['path']!=rotated['path']
passed('Compared share revisions, durable update receipts, rotate and revoke prevent stale updates and never reactivate a withdrawn slug')
album=next(a for a in cat.albums(cat.grant(7)) if not a['folder']);dynamic=create(dict(mode='link',album_id=album['id']));slug=dynamic['path'].split('/')[-1];assert dynamic['photo_count']==1
with cat.db('one',True) as c:c.execute('INSERT INTO acollections_files VALUES(1,2,1700000000)')
assert len(s.public(slug)[1])==2
with cat.db('one',True) as c:c.execute('DELETE FROM acollections WHERE id=1');c.execute("INSERT INTO acollections VALUES(1,'reused-id',0,1700000000,1700000000)")
fails(lambda:s.public(slug))
passed('Native album shares follow actual membership and refuse a deleted/recreated album even when its numeric id is reused')
replacement=create(dict(mode='link',photos=[next(p for p in cat.photos(cat.grant(7)) if p['id']==1)['uuid']]))
with cat.db('one',True) as c:c.execute('DELETE FROM afiles WHERE id=1');c.execute("INSERT INTO afiles(id,folder_id,name,size,file_type,created_at,modified_at,taken_date,width,height) VALUES(1,1,'replacement.jpg',1,1,1700000000,1700000000,1700000000,320,240)")
assert s.public(replacement['path'].split('/')[-1])[1]==[]
passed('A deleted/reused native file id cannot substitute a different photo into an existing selected-photo share')
cat.save_grant(7,['one'],'one',True,dict(upload=False,edit=False,delete=False,share=False));fails(lambda:s.public(reissued['path'].split('/')[-1]))
assert s.get(reissued['id'],7)['status']=='unavailable';change(s,reissued['id'],7,False,dict(action='revoke',revision=reissued['revision'],operation_id='no-rights-withdraw-'+uuid.uuid4().hex))
passed('Removing creation permission disables existing access while the creator can still withdraw the share')
assert originals=={p:hashlib.sha256(Path(p).read_bytes()).hexdigest() for p in originals}
passed('All generated original image bytes remain unchanged')
(ROOT/'work/integration-phase14/shares-sql-report.json').write_text(json.dumps(dict(passed=True,checks=checks,scope='Actual native table definitions and SQLite with generated originals; no HTTP/password/media-stream/guest-cookie/UI test claim'),ensure_ascii=False,indent=2),encoding='utf-8')
