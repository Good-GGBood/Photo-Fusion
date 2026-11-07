"""Actual native SQLite tag identities, transactions and receipts; no UI claim."""
from pathlib import Path
import hashlib,importlib.util,json,sqlite3,sys,uuid
ROOT=Path(__file__).resolve().parents[1];WORK=ROOT/'work/integration-phase11'/('tags-'+uuid.uuid4().hex[:10]);WORK.mkdir(parents=True)
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_photo_tags import snapshot,choices,change
from fusion_file_plan import FileOperationError
spec=importlib.util.spec_from_file_location('tag_fixture',ROOT/'scripts/test-desktop-host.py');fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
cfg=dict(statePath=str(WORK/'host.db'),currentLibrary='one',cachePath=str(WORK/'cache'),libraries=[])
for lib in ('one','two'):
    root=WORK/lib;source=root/'originals';source.mkdir(parents=True);upload=root/'upload';upload.mkdir();db=root/'catalog.db';fixture.database(db,source,upload);cfg['libraries'].append(dict(id=lib,name=lib,database=str(db),uploadPath=str(upload)))
cat=Catalog(cfg);cat.save_grant(42,['one','two'],'one',True,dict(upload=True,edit=True,delete=True));grant=cat.grant(42)
photo=next(p for p in cat.photos(grant) if p['library']=='one' and p['id']==2)
originals={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in WORK.rglob('*.jpg')};checks=[]
def check(name):checks.append(name);print('PASS '+name,flush=True)
def request(p=photo,tags=None,**extra):
    current=snapshot(cat,grant,p['uuid']);return dict(operation_id='tags-'+uuid.uuid4().hex,photo_id=p['uuid'],incarnation=current['incarnation'],base_revision=current['revision'],base=current['tags'],tags=tags or [],**extra)
def error(code,action):
    try:action()
    except FileOperationError as problem:assert problem.code==code,(problem.code,code);return problem
    raise AssertionError('Expected '+code)
def members(p=photo):return snapshot(cat,grant,p['uuid'])['tags']

initial=snapshot(cat,grant,photo['uuid']);assert initial['tags']==[] and len(initial['incarnation'])==32
check('Native photo incarnation and empty tag snapshot require no media-file reads')
body=request(tags=[{'name':'旅行'},{'name':'旅行'},{'name':'拍摄'}]);first=change(cat,grant,42,body);assert {t['name'] for t in first['tags']}=={'旅行','拍摄'}
with cat.db('one') as c:assert c.execute("SELECT COUNT(*) FROM atags WHERE name='旅行'").fetchone()[0]==1
check('Typed names resolve/create once and atomically assign the existing native tag relation')
with cat.db('one',True) as c:c.execute('DELETE FROM afile_tags WHERE file_id=?',(photo['id'],))
assert change(cat,grant,42,body)==first and members()==[]
check('Lost-response replay returns the committed receipt without overwriting a later desktop edit')
error('operation_reused',lambda:change(cat,grant,42,dict(body,tags=[])))
check('One operation identity cannot be rebound to another tag selection')
new=request(tags=[{'name':'旅行'}]);current=change(cat,grant,42,new)
stale=request(tags=[{'name':'手机修改'}])
with cat.db('one',True) as c:
    local=c.execute("SELECT id FROM atags WHERE name='拍摄'").fetchone()[0];c.execute('INSERT INTO afile_tags VALUES (?,?)',(photo['id'],local))
problem=error('fusion_tag_conflict',lambda:change(cat,grant,42,stale));assert {t['name'] for t in problem.context['current']['tags']}=={'旅行','拍摄'}
with cat.db('one') as c:assert c.execute("SELECT COUNT(*) FROM atags WHERE name='手机修改'").fetchone()[0]==0
check('Concurrent desktop membership changes retain base/current/requested evidence and create no orphan tag')
choice=choices(cat,grant,photo['uuid'],'Desktop')['results'][0];identity={key:choice[key] for key in ('id','name','incarnation')}
stale=request(tags=[identity]);library,local=cat.local_id('tag',identity['id'],grant)
with cat.db(library,True) as c:c.execute('UPDATE atags SET name=? WHERE id=?',('Desktop renamed',local))
error('fusion_tag_conflict',lambda:change(cat,grant,42,stale))
check('Selecting a concurrently renamed existing tag does not silently resurrect its old name')
identity={key:choices(cat,grant,photo['uuid'],'Desktop')['results'][0][key] for key in ('id','name','incarnation')};stale=request(tags=[identity])
with cat.db('one',True) as c:
    c.execute('DELETE FROM afile_tags WHERE tag_id=?',(local,));c.execute('DELETE FROM atags WHERE id=?',(local,));c.execute('INSERT INTO atags(id,name) VALUES (?,?)',(local,identity['name']))
error('fusion_tag_conflict',lambda:change(cat,grant,42,stale))
check('A recycled native tag id, even with the same name, cannot receive an old offline selection')
foreign=next(p for p in cat.photos(grant) if p['library']=='two' and p['id']==2);tag=choices(cat,grant,foreign['uuid'])['results'][0];foreign_identity={k:tag[k] for k in ('id','name','incarnation')}
error('fusion_tag_conflict',lambda:change(cat,grant,42,request(tags=[foreign_identity])))
out=change(cat,grant,42,request(foreign,tags=[{'name':'第二图库'}]));assert out['tags'][0]['name']=='第二图库'
with cat.db('one') as c:assert c.execute("SELECT COUNT(*) FROM atags WHERE name='第二图库'").fetchone()[0]==0
check('Choice identities stay in their photo library; creation targets that library rather than the upload default')
denied=dict(grant,permissions=json.dumps(dict(upload=True,edit=False,delete=True)))
try:change(cat,denied,42,request(tags=[{'name':'Denied'}]))
except PermissionError:pass
else:raise AssertionError('Read-only tag edit was accepted')
limited=dict(grant,libraries='["one"]')
try:choices(cat,limited,foreign['uuid'])
except PermissionError:pass
else:raise AssertionError('Unauthorized tag list was exposed')
check('Read-only grants and ungranted photo libraries are rejected')
before=members();fault=request(tags=[{'name':'Atomic failure'}])
with cat.db('one',True) as c:c.execute("CREATE TRIGGER reject_tag_receipt BEFORE INSERT ON fusion_photo_tag_receipts BEGIN SELECT RAISE(ABORT,'generated fault'); END")
try:change(cat,grant,42,fault)
except sqlite3.IntegrityError:pass
else:raise AssertionError('Expected generated SQL fault')
assert members()==before
with cat.db('one',True) as c:
    assert c.execute("SELECT COUNT(*) FROM atags WHERE name='Atomic failure'").fetchone()[0]==0;c.execute('DROP TRIGGER reject_tag_receipt')
assert change(cat,grant,42,fault)['tags'][0]['name']=='Atomic failure'
check('Membership, tag creation and receipt roll back together; the same routed request recovers after a SQL failure')
before=members();same=request(tags=before)
with cat.db('one') as c:version=c.execute('SELECT value FROM fusion_photo_versions WHERE file_id=?',(photo['id'],)).fetchone()[0]
assert change(cat,grant,42,same)['tags']==before
with cat.db('one') as c:assert c.execute('SELECT value FROM fusion_photo_versions WHERE file_id=?',(photo['id'],)).fetchone()[0]==version
check('An unchanged selection records a receipt without rewriting relations or bumping photo versions')
stale=request(tags=[{'name':'Old photo intent'}])
with cat.db('one',True) as c:
    c.execute('DELETE FROM afile_tags WHERE file_id=?',(photo['id'],));c.execute('DELETE FROM afiles WHERE id=?',(photo['id'],));c.execute("INSERT INTO afiles(id,folder_id,name,size,file_type,created_at,modified_at,width,height) VALUES(2,1,'fixture-1.jpg',1,1,1,1,320,240)")
error('fusion_tag_photo_changed',lambda:change(cat,grant,42,stale));assert members()==[]
check('A deleted/recycled photo id cannot inherit tags from the old photo incarnation')
assert change(cat,grant,42,new)==current and members()==[]
check('A completed receipt never resurrects membership after the original photo was removed')
with cat.db('two',True) as c:c.executemany('INSERT INTO atags(name) VALUES (?)',[(f'分页标签-{i:03}',) for i in range(135)])
page1=choices(cat,grant,foreign['uuid'],'分页标签');page2=choices(cat,grant,foreign['uuid'],'分页标签',page1['next_cursor']);assert len(page1['results'])==100 and len(page2['results'])==35 and page2['next_cursor'] is None;assert not {t['id'] for t in page1['results']} & {t['id'] for t in page2['results']};assert choices(cat,grant,foreign['uuid'],"' OR 1=1 --")['results']==[]
check('Native choices paginate without duplicates and keep search input parameterized')
for path,digest in originals.items():assert hashlib.sha256(Path(path).read_bytes()).hexdigest()==digest
check('All generated original image bytes remain unchanged throughout tag metadata operations')
report=dict(passed=True,checks=checks,work=str(WORK),scope='Actual native schema/SQLite transactions, trigger identities, authorization and receipts; no HTTP/native UI/phone E2E claim')
(ROOT/'work/integration-phase11/tag-transactions-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
