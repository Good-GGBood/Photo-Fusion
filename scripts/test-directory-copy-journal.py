"""Real folder IO/catalog recovery with synthetic media metadata/name keys.

No codec, phone or native-window acceptance claim. Native preparation and real
HTTP sync have a separate generated-media integration test.
"""
from pathlib import Path
import argparse
from fusion_test_paths import distinct_volume_root
import hashlib,importlib.util,json,os,sqlite3,subprocess,sys,uuid
R=Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser()
parser.add_argument('--cross-volume-work',type=Path,help='Explicit external test root for a real second-volume check; omitted in isolated runs')
args,_unknown=parser.parse_known_args()
W=R/'work'/os.environ.get('FUSION_TEST_PHASE','integration-phase33')/'directory-copy-state';W.mkdir(parents=True,exist_ok=True)
sys.path.insert(0,str(R/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_local_files import perform,recover,enqueue,ORIGIN
from fusion_file_plan import FileOperationError
from fusion_file_execution import marker_path
import fusion_folder_io as trees
import fusion_file_io as files
import fusion_native
_native=fusion_native.call
def synthetic_names(config,action,payload):
    assert action=='file_name_keys'
    return dict(keys=['synthetic '+p for p in payload['names']])
fusion_native.call=synthetic_names
if len(sys.argv)>1 and sys.argv[1]=='--child':
    data=json.loads(Path(sys.argv[2]).read_text(encoding='utf-8'))
    perform(Catalog(data['config']),data['request'],lambda point:os._exit(77) if point==sys.argv[3] else None);sys.exit(0)
loader=importlib.util.spec_from_file_location('fixture',R/'scripts/test-desktop-host.py');fixture=importlib.util.module_from_spec(loader);loader.loader.exec_module(fixture)
checks=[];crashes=[]
def passed(label):checks.append(label);print('PASS',label,flush=True)
def sha(p):
    with Path(files._native_path(p)).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def setup(cross=False,replace=False,external=False):
    home=W/uuid.uuid4().hex;home.mkdir();source=home/'Trip';upload=home/'phone';source.mkdir();upload.mkdir();db=home/'catalog.db';fixture.database(db,source,upload)
    # The generated host fixture predates the 0.58 copy journal fields. Keep
    # this test's schema explicit instead of treating a fixture omission as a
    # product catalog-update failure.
    with sqlite3.connect(db) as c:
        for column,kind in [('motion_photo_length','INTEGER'),('motion_photo_detector_version','INTEGER'),('motion_photo_source_sha256','TEXT')]:
            c.execute(f'ALTER TABLE afiles ADD COLUMN {column} {kind}')
    deep=source/'深层';deep.mkdir();(deep/'Empty').mkdir();(source/'Empty').mkdir();(source/'.hidden').mkdir();(source/'.hidden'/'not-indexed.jpg').write_bytes(b'hidden file bytes')
    (source/'fixture-0.MOV').write_bytes(b'generated motion bytes');(source/'fixture-0.AAE').write_bytes(b'Apple sidecar');(source/'fixture-0.JPG.XMP').write_bytes(b'XMP bytes');(deep/'note.bin').write_bytes(b'unknown resource')
    if os.name=='nt':
        for p in [source,deep,source/'fixture-0.jpg']:
            with open(str(p)+':中文备注','wb') as f:f.write(b'generated named stream')
    target=home/'Destination'
    if cross:
        if args.cross_volume_work is None:raise AssertionError('cross-volume fixture requires --cross-volume-work; isolated runs skip it')
        target=distinct_volume_root(args.cross_volume_work,source)/home.name/'Destination'
    target.mkdir(parents=True)
    cfg=dict(enabled=False,currentLibrary='one',statePath=str(home/'host.db'),cachePath=str(home/'cache'),libraries=[dict(id='one',database=str(db),uploadPath=str(upload))]);cat=Catalog(cfg)
    with cat.db('one',True) as c:
        c.execute('INSERT INTO afiles(id,folder_id,name,size,file_type) VALUES(50,1,?,?,2)',('fixture-0.MOV',(source/'fixture-0.MOV').stat().st_size))
        c.execute('UPDATE afiles SET live_photo_video_id=50,is_favorite=1,comments=?,embeds=? WHERE id=1',('source organization',b'unchanged source vectors'))
        if not external:
            c.execute("INSERT INTO albums(id,name,path,file_types,excluded_folders) VALUES(3,'Target',?,7,'[]')",(str(target),));c.execute('INSERT INTO afolders(id,album_id,name,path) VALUES(3,3,?,?)',(target.name,str(target)))
    data=dict(origin='photo-fusion-folder-copy-input-v1',library='one',source=str(source),target_path=str(target),target_album_id=3,folders=['.','深层','深层/Empty','Empty'],items=[])
    for p in sorted(source.iterdir()):
        if p.suffix.lower() not in ('.jpg','.mov'):continue
        kind=2 if p.suffix.lower()=='.mov' else 1;metadata=dict(size=p.stat().st_size,file_type=kind,width=320,height=240,taken_date=0,created_at=1,modified_at=p.stat().st_mtime_ns//1000000,media_subtype='live_photo' if p.name=='fixture-0.jpg' else None)
        data['items'].append(dict(relative=p.name,metadata=metadata,expected=dict(size=p.stat().st_size,mtime_ns=p.stat().st_mtime_ns,sha256=sha(p)),pair_relative='fixture-0.MOV' if p.name=='fixture-0.jpg' else None))
    spec=dict(origin=ORIGIN,scope='folder',library='one',folder_path=str(source),folder_id=1,action='copy',catalog_version=2,operation_id=str(uuid.uuid4()),target_path=str(target),target_album_id=0 if external else 3,policy='replace' if replace else 'keep_both')
    if not external:
        manifest=home/'cache/native-tree-inputs'/(str(uuid.uuid4())+'.json');manifest.parent.mkdir(parents=True);Path(files._native_path(manifest)).write_text(json.dumps(data),encoding='utf-8');spec.update(target_folder_id=3,metadata_manifest=dict(path=str(manifest),sha256=sha(manifest)))
    destination=target/source.name
    if replace:
        destination.mkdir();(destination/'old-only.bin').write_bytes(b'original destination bytes')
        with cat.db('one',True) as c:
            c.execute('INSERT INTO afolders(id,album_id,name,path) VALUES(6,3,?,?)',(source.name,str(destination)));c.execute("INSERT INTO afiles(id,folder_id,name,size,file_type,comments) VALUES(60,6,'old-only.jpg',1,1,'old organization')")
    return dict(home=home,source=source,target=target,destination=destination,cat=cat,cfg=cfg,spec=spec,original=trees.inventory(source),external=external)
def verify(v,value):
    cat=v['cat'];destination=Path(value['path']);assert trees.matches(v['source'],v['original']);assert trees.matches(destination,v['original'],False)
    with cat.db('one') as c:
        source=dict(c.execute('SELECT * FROM afiles WHERE id=1').fetchone());assert source['comments']=='source organization' and source['embeds']==b'unchanged source vectors' and source['live_photo_video_id']==50
        assert c.execute('SELECT COUNT(*) FROM afile_tags WHERE file_id=1').fetchone()[0]==1
        assert c.execute('SELECT COUNT(*) FROM acollections_files WHERE file_id=1').fetchone()[0]==1
        rows=c.execute('SELECT a.* FROM afiles a JOIN afolders f ON f.id=a.folder_id WHERE f.path=?',(str(destination),)).fetchall()
        if v['external']:assert not rows
        else:
            assert len(rows)==4;photo=next(p for p in rows if p['name']=='fixture-0.jpg');movie=next(p for p in rows if p['name']=='fixture-0.MOV')
            assert photo['id'] not in (1,50) and movie['id'] not in (1,50) and photo['live_photo_video_id']==movie['id'] and photo['taken_date']==0
            assert not photo['is_favorite'] and photo['embeds'] is None and not photo['has_tags']
            assert c.execute('SELECT COUNT(*) FROM afolders WHERE album_id=3 AND path LIKE ?',(str(destination)+'%',)).fetchone()[0]==4
        jobs=c.execute('SELECT phase FROM fusion_file_operations WHERE user_id=0').fetchall();assert len(jobs)==1 and jobs[0][0]=='done'
    assert not marker_path(cat,'one').exists()

v=setup();value=perform(v['cat'],v['spec']);verify(v,value);assert perform(v['cat'],v['spec'])==value;assert not files.lexists(v['spec']['metadata_manifest']['path'])
passed('Complete checked tree, hidden/unknown/sidecar/empty directories and Windows ADS copy; new native IDs/pairs, epoch0; source tags/collections/vectors preserved; same receipt once')
v=setup();v['destination'].mkdir();(v['destination']/'competing.bin').write_bytes(b'keep this')
value=perform(v['cat'],v['spec']);verify(v,value);assert Path(value['path']).name=='Trip (1)' and (v['destination']/'competing.bin').read_bytes()==b'keep this'
passed('Keep-both chooses one unused directory name for the whole tree without changing a competing destination')
v=setup(replace=True);value=perform(v['cat'],v['spec']);verify(v,value);assert not (v['destination']/'old-only.bin').exists()
with v['cat'].db('one') as c:assert not c.execute('SELECT 1 FROM afiles WHERE id=60').fetchone()
passed('Replace retires the entire old tree and its old photo IDs only after the complete copy/catalog commit')
if args.cross_volume_work:
    v=setup(cross=True);value=perform(v['cat'],v['spec']);verify(v,value)
    passed('Actual distinct-volume checked folder copy preserves all source files and named streams')
else:
    print('SKIP distinct-volume folder copy: no --cross-volume-work supplied; no external volume was accessed',flush=True)
v=setup(external=True);value=perform(v['cat'],v['spec']);verify(v,value)
passed('External export uses the same journal and complete directory IO without creating photo or folder records')
v=setup();enqueue(v['cat'],v['spec']);files.unlink(v['spec']['metadata_manifest']['path']);recover(v['cat']);verify(v,perform(v['cat'],v['spec']))
passed('Accepted native metadata is sealed in the same SQL receipt; recovery does not depend on the temporary input JSON remaining on disk')
for kind in ['source-bytes','source-metadata','target-metadata','late-target','cancel','sql-failure','parent-identity']:
    v=setup(replace=kind=='target-metadata');cat=v['cat'];spec=v['spec']
    def checkpoint(point):
        if point!='copied:0':return
        if kind=='source-bytes':(v['source']/'fixture-0.jpg').write_bytes(b'new source bytes')
        elif kind in ('source-metadata','target-metadata'):
            with cat.db('one',True) as c:c.execute('UPDATE afiles SET comments=? WHERE id=?',('concurrent edit',1 if kind=='source-metadata' else 60))
        elif kind=='late-target':v['destination'].mkdir();(v['destination']/'competing.bin').write_bytes(b'late write')
        elif kind=='cancel':
            with cat.db('one',True) as c:c.execute('UPDATE fusion_file_operations SET cancel_requested=1')
        elif kind=='sql-failure':
            with cat.db('one',True) as c:c.execute("CREATE TRIGGER copy_test_fail BEFORE INSERT ON afiles WHEN NEW.folder_id>3 BEGIN SELECT RAISE(FAIL,'injected SQL failure');END")
        elif kind=='parent-identity':
            v['target'].rename(v['target'].with_name('Saved Destination'));v['target'].mkdir()
    try:perform(cat,spec,checkpoint)
    except FileOperationError:pass
    else:raise AssertionError(kind+' must not publish a successful copy')
    if kind!='source-bytes':assert trees.matches(v['source'],v['original'])
    if kind=='target-metadata':
        assert (v['destination']/'old-only.bin').read_bytes()==b'original destination bytes'
        with cat.db('one') as c:assert c.execute('SELECT comments FROM afiles WHERE id=60').fetchone()[0]=='concurrent edit'
    elif kind=='late-target':assert (v['destination']/'competing.bin').read_bytes()==b'late write'
    elif kind!='parent-identity':assert not v['destination'].exists()
    if kind=='source-metadata':
        with cat.db('one') as c:assert c.execute('SELECT comments FROM afiles WHERE id=1').fetchone()[0]=='concurrent edit'
    passed(kind+' invalidates the old plan or cancels it; source and competing/newer user data survive')

for point in ['prepared','marked','directory_created:0','copy_created:0','copied:0','moving','target_parked','published','committed','done_recorded']:
    v=setup(replace=True);manifest=v['home']/'request.json';manifest.write_text(json.dumps(dict(config=v['cfg'],request=v['spec'])),encoding='utf-8')
    child=subprocess.run([sys.executable,str(Path(__file__)), '--child',str(manifest),point],capture_output=True);assert child.returncode==77,(point,child.stdout[-1000:],child.stderr[-2000:])
    recover(v['cat']);value=perform(v['cat'],v['spec']);verify(v,value);crashes.append(point)
passed('Ten actual child-process exits across tree staging/publication/catalog commit recover to exactly one full copy, including replacement backup cleanup')
(W.parent/'directory-copy-state-report.json').write_text(json.dumps(dict(passed=True,checks=checks,crashPoints=crashes,skipped=['distinct-volume folder copy'] if args.cross_volume_work is None else [],scope=__doc__),indent=2),encoding='utf-8')
