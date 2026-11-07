"""Actual native SQLite planning/receipts; no original file is moved here."""
from pathlib import Path
import hashlib
import importlib.util
import json
import sqlite3
import sys
import uuid

ROOT=Path(__file__).resolve().parents[1]
WORK=ROOT/'work/integration-phase9/plans'/uuid.uuid4().hex
WORK.mkdir(parents=True)
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_file_plan import FileOperationError,plan,position,token,folder,folders,valid_name
import fusion_file_operations as operations
spec=importlib.util.spec_from_file_location('native_fixture',ROOT/'scripts/test-desktop-host.py')
fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
cfg=dict(statePath=str(WORK/'host.db'),currentLibrary='one',cachePath=str(WORK/'cache'),libraries=[])
for name in ('one','two'):
    root=WORK/name;source=root/'originals';source.mkdir(parents=True);upload=root/'upload';upload.mkdir()
    database=root/'catalog.db';fixture.database(database,source,upload)
    cfg['libraries'].append(dict(id=name,name=name,database=str(database),uploadPath=str(upload)))
cat=Catalog(cfg);cat.save_grant(42,['one'],'one',True,dict(upload=True,edit=True,delete=True));grant=cat.grant(42)
source=WORK/'one/originals';target=source/'Target';target.mkdir()
with cat.db('one',True) as c:c.execute('INSERT INTO afolders(id,album_id,name,path) VALUES(3,1,?,?)',(target.name,str(target)))
photo=next(p for p in cat.photos(grant) if p['id']==1)
checks=[]


def check(name):checks.append(name);print('PASS '+name,flush=True)
def request(p=photo,**changes):
    return dict(operation_id='file-op-'+uuid.uuid4().hex,photo_id=p['uuid'],operation='rename',name='Renamed.jpg',base=position(cat,p),**changes)
def expect_error(code,action):
    try:action()
    except FileOperationError as error:assert error.code==code,(error.code,code)
    else:raise AssertionError('Expected '+code)


before={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in WORK.rglob('*') if p.suffix=='.jpg'}
base=position(cat,photo);assert all(isinstance(v,str) for v in base['stat'].values())
assert json.loads(json.dumps(base))==base
check('64-bit physical identity roundtrips losslessly as JSON strings')
value=plan(cat,grant,request());assert value['resources'][0]['destination']==str(source/'Renamed.jpg')
check('Rename plans retain native photo identity without touching a file')
same=request();same['name']=photo['name'];assert plan(cat,grant,same)['unchanged']
for name in ['../other.jpg','CON.jpg','bad:name.jpg','.hidden.jpg','tail.jpg ','x'*256+'.jpg']:
    expect_error('invalid_name',lambda:valid_name(name))
check('Traversal, reserved names, hidden names and invalid filenames are rejected')
changed=request();changed['base']['stat']['inode']='not-the-original'
expect_error('fusion_file_conflict',lambda:plan(cat,grant,changed))
check('A replaced physical source cannot receive a stale offline action')
different=request();different['name']='Renamed.png'
expect_error('extension_changed',lambda:plan(cat,grant,different))
upper=request();upper['name']='Renamed.JPG';assert plan(cat,grant,upper)['resources'][0]['new_name']=='Renamed.JPG'
check('Extensions are preserved while their requested case is honored')
target_token=token(cat,'one',3)
move=request();move.update(operation='move',target_folder=target_token,on_conflict='rename');move.pop('name')
(target/photo['name']).write_bytes(b'foreign destination')
planned=plan(cat,grant,move);assert planned['resources'][0]['new_name']=='fixture-0 (1).jpg'
assert (target/photo['name']).read_bytes()==b'foreign destination'
move['on_conflict']='skip';assert plan(cat,grant,move)['skipped']
check('Pinned grouped rename-or-skip collision policy never overwrites a destination')
root_listing=folders(cat,grant,photo['uuid']);assert all(item['path'].startswith('pf-folder:') for item in root_listing['folders'])
children=folders(cat,grant,photo['uuid'],token(cat,'one',1));assert any(item['name']=='Target' for item in children['folders'])
try:folder(cat,grant,token(cat,'two',1))
except PermissionError:pass
else:raise AssertionError('Unauthorized library folder exposed')
outside=WORK/'one/outside';outside.mkdir()
with cat.db('one',True) as c:c.execute('INSERT INTO afolders(id,album_id,name,path) VALUES(4,1,?,?)',('Escape',str(source/'..'/'outside')))
expect_error('unavailable_folder',lambda:folder(cat,grant,token(cat,'one',4)))
check('Folder browsing uses opaque scoped IDs and rejects resolved paths outside a root')

# Existing native pairing supplies JPEG/MOV/AAE/XMP grouping, not guessed file
# types. The MOV bytes are a planning fixture, not a playback compatibility test.
movie=source/'fixture-0.MOV';movie.write_bytes(b'generated companion resource')
with cat.db('one',True) as c:
    c.execute('INSERT INTO afiles(id,folder_id,name,size,file_type,created_at,modified_at,width,height) VALUES(50,1,?,?,2,1,1,320,240)',(movie.name,movie.stat().st_size))
    c.execute("UPDATE afiles SET live_photo_video_id=50,media_subtype='live_photo' WHERE id=1")
(source/'fixture-0.AAE').write_bytes(b'generated Apple edit metadata')
(source/'fixture-0.JPG.XMP').write_bytes(b'generated XMP metadata')
photo=next(p for p in cat.photos(grant) if p['id']==1)
paired=request(photo);group=plan(cat,grant,paired)
assert {item['new_name'] for item in group['resources']}=={'Renamed.jpg','Renamed.MOV','Renamed.AAE','Renamed.JPG.XMP'}
assert {item['id'] for item in group['resources'] if item['id']}=={1,50}
check('Native Live pairing and both sidecar naming conventions form one group')
only_images=WORK/'one/images-only';only_images.mkdir()
with cat.db('one',True) as c:
    c.execute("INSERT INTO albums(id,name,path,file_types,excluded_folders) VALUES(3,'Images only',?,1,'[]')",(str(only_images),))
    c.execute('INSERT INTO afolders(id,album_id,name,path) VALUES(5,3,?,?)',(only_images.name,str(only_images)))
paired_move=request(photo);paired_move.update(operation='move',target_folder=token(cat,'one',5),on_conflict='rename');paired_move.pop('name')
expect_error('excluded_target',lambda:plan(cat,grant,paired_move))
check('A destination cannot split a pair through its media-type filters')

queued=request(photo);library,row=operations.enqueue(cat,grant,42,queued)
again=operations.enqueue(cat,grant,42,queued)[1];assert again['id']==row['id'] and again['phase']=='queued'
expect_error('operation_reused',lambda:operations.enqueue(cat,grant,42,dict(queued,name='Other.jpg')))
wire=operations.public(cat,library,row)['id']
try:operations.get(cat,grant,99,wire)
except PermissionError:pass
else:raise AssertionError('Another account could inspect a private file job')
check('Durable receipt identity rejects changed payloads and isolates job owners')
cat.save_grant(42,['one'],'one',True,dict(upload=True,edit=False,delete=False));changed_grant=cat.grant(42)
expect_error('permission_changed',lambda:operations.actor_grant(cat,'one',row))
try:operations.enqueue(cat,changed_grant,42,request(photo))
except PermissionError:pass
else:raise AssertionError('Read-only account queued a file edit')
cat.save_grant(42,['one'],'one',True,dict(upload=True,edit=True,delete=True));grant=cat.grant(42)
check('Queued work rechecks grant revisions and read-only accounts cannot enqueue edits')

old=next(p for p in cat.photos(grant) if p['id']==3);stale=request(old)
with cat.db('one',True) as c:
    original=dict(c.execute('SELECT * FROM afiles WHERE id=3').fetchone());c.execute('DELETE FROM afiles WHERE id=3')
    columns=','.join('"'+key+'"' for key in original);values=','.join('?' for _ in original)
    c.execute('INSERT INTO afiles('+columns+') VALUES('+values+')',tuple(original.values()))
new=next(p for p in cat.photos(grant) if p['id']==3)
assert position(cat,new)['incarnation']!=stale['base']['incarnation']
expect_error('fusion_file_conflict',lambda:plan(cat,grant,stale))
check('Reusing a deleted numeric native ID cannot target the later photo incarnation')
for name,digest in before.items():assert hashlib.sha256(Path(name).read_bytes()).hexdigest()==digest
assert not (source/'Renamed.jpg').exists()
report=dict(passed=True,checks=checks,originalFixtureBytesUnchanged=True,personalLibraryWrites=False,
            scope='Real generated native PF SQLite catalogs and filesystem planning/receipts. No disk move, HTTP, native full UI or device claim.')
(WORK.parent/'report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
print('PASS native catalog planning and identity/permission receipts',flush=True)
