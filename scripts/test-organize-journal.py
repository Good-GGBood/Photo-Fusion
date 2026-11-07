"""Date-directory journal IO/SQL/process exits; scanner metadata is synthetic.

Separate native/HTTP tests cover codecs/layout preparation. No window/phone or
power-loss acceptance is inferred from these real child-process exits.
"""
from pathlib import Path
import hashlib,importlib.util,json,os,shutil,subprocess,sys,uuid
R=Path(__file__).resolve().parents[1];W=R/'work'/os.environ.get('FUSION_TEST_PHASE','integration-phase34')/'organize-state';W.mkdir(parents=True,exist_ok=True)
sys.path.insert(0,str(R/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_local_files import perform,enqueue,recover,batch,ORIGIN
from fusion_file_plan import FileOperationError
from fusion_file_execution import marker_path
from fusion_organize import cancel
import fusion_file_io as files
if len(sys.argv)>1 and sys.argv[1]=='--child':
    data=json.loads(Path(sys.argv[2]).read_text(encoding='utf-8'))
    perform(Catalog(data['config']),data['request'],lambda stage:os._exit(77) if stage==sys.argv[3] else None);sys.exit(0)
loader=importlib.util.spec_from_file_location('fixture',R/'scripts/test-desktop-host.py');fixture=importlib.util.module_from_spec(loader);loader.loader.exec_module(fixture)
checks=[];crashes=[]
def passed(label):checks.append(label);print('PASS',label,flush=True)
def sha(path):
    with Path(path).open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()
def seal(v,spec):
    identifier=spec['organize']['batch'];root=Path(v['cfg']['cachePath'])/'native-organize-inputs'/identifier;root.mkdir(parents=True)
    context=dict(origin='photo-fusion-organize-input-v1',library='one',batch=identifier,base_path=str(v['target']),base_folder_id=2,album_id=2,source_root=str(v['source']),layout='day',raw=False)
    (root/'context.json').write_text(json.dumps(context),encoding='utf-8');(root/'input.lock').write_bytes(b'');(root/'prepared.json').write_text(json.dumps(dict(context,requests=[spec],failedPaths=[])),encoding='utf-8');return root
def setup():
    home=W/uuid.uuid4().hex;home.mkdir();source=home/'source';target=home/'phone';source.mkdir();target.mkdir();database=home/'catalog.db';fixture.database(database,source,target)
    cfg=dict(enabled=False,statePath=str(home/'host.db'),cachePath=str(home/'cache'),currentLibrary='one',libraries=[dict(id='one',database=str(database),uploadPath=str(target))]);cat=Catalog(cfg)
    photo=source/'fixture-0.jpg';movie=source/'fixture-0.MOV';sidecar=source/'fixture-0.JPG.XMP';movie.write_bytes(b'generated opaque movie bytes');sidecar.write_bytes(b'generated XMP')
    if os.name=='nt':
        with open(str(photo)+':notes','wb') as f:f.write(b'preserve source ADS')
    resources=[]
    for i,p in enumerate([photo,movie,sidecar]):
        metadata=None if i==2 else dict(size=p.stat().st_size,file_type=i+1,width=320,height=240,created_at=1,modified_at=p.stat().st_mtime_ns//1000000000,taken_date=0,media_subtype='live_photo' if i==0 else None)
        resources.append(dict(source=str(p),suffix=['.jpg','.MOV','.JPG.XMP'][i],metadata=metadata,expected=dict(size=p.stat().st_size,mtime_ns=p.stat().st_mtime_ns,sha256=sha(p)),pair=1 if i==0 else None))
    with cat.db('one',True) as c:c.execute('UPDATE afiles SET is_favorite=1,comments=?,embeds=? WHERE id=1',('keep source organization',b'original native vector'))
    spec=dict(origin=ORIGIN,scope='copy',library='one',action='import',operation_id=str(uuid.uuid4()),file_path=str(photo),resources=resources,target_folder_id=None,target_path=str(target/'1970/1970-01-01'),policy='keep_both',organize=dict(batch=str(uuid.uuid4()),base_path=str(target),base_folder_id=2,album_id=2,source_root=str(source),relative='1970/1970-01-01',source_refs=[],capture_overrides=[]))
    v=dict(home=home,source=source,target=target,cat=cat,cfg=cfg,spec=spec,original={str(p):files.fingerprint(p) for p in [photo,movie,sidecar]});v['intent']=seal(v,spec);return v
def verify(v,value):
    cat=v['cat'];spec=v['spec'];leaf=Path(value['path']).parent
    assert all(files.matches(p,meta) for p,meta in v['original'].items()) and not marker_path(cat,'one').exists()
    with cat.db('one') as c:
        old=c.execute('SELECT * FROM afiles WHERE id=1').fetchone();assert old['comments']=='keep source organization' and old['is_favorite'] and old['embeds']==b'original native vector'
        assert c.execute('SELECT COUNT(*) FROM afile_tags WHERE file_id=1').fetchone()[0]==1 and c.execute('SELECT COUNT(*) FROM acollections_files WHERE file_id=1').fetchone()[0]==1
        photo=c.execute('SELECT * FROM afiles WHERE id=?',(value['file_id'],)).fetchone();movie=c.execute('SELECT * FROM afiles WHERE id=?',(photo['live_photo_video_id'],)).fetchone()
        assert photo['id']!=1 and movie['file_type']==2 and photo['folder_id']==movie['folder_id']
        assert Path(c.execute('SELECT path FROM afolders WHERE id=?',(photo['folder_id'],)).fetchone()[0])==leaf
        assert c.execute('SELECT COUNT(*) FROM afolders WHERE path IN (?,?)',(str(v['target']/'1970'),str(leaf))).fetchone()[0]==2
        assert c.execute('SELECT has_subfolders FROM afolders WHERE id=2').fetchone()[0]==1
    assert files.matches(value['path'],v['original'][spec['resources'][0]['source']],False) and files.matches(str(Path(value['path']).with_suffix('.MOV')),v['original'][spec['resources'][1]['source']],False)
    assert Path(value['path']).with_name(Path(value['path']).stem+spec['resources'][2]['suffix']).is_file()

v=setup();value=perform(v['cat'],v['spec']);verify(v,value);assert perform(v['cat'],v['spec'])==value and not v['intent'].exists()
passed('Missing year/day directories, all native folder/photo/pair records and one receipt commit with original bytes/ADS/tags/collections/vectors intact; private completed intent cleans')
second=json.loads(json.dumps(v['spec']));second['operation_id']=str(uuid.uuid4());second['organize']['batch']=str(uuid.uuid4());seal(v,second);again=perform(v['cat'],second);assert again['file_id']==value['file_id'] and again['result']['skipped']
with v['cat'].db('one') as c:assert c.execute('SELECT COUNT(*) FROM afiles WHERE folder_id=(SELECT folder_id FROM afiles WHERE id=?)',(value['file_id'],)).fetchone()[0]==2
passed('A new batch compares the complete indexed Live/XMP family and skips it without cloning native IDs')
v=setup();leaf=Path(v['spec']['target_path']);leaf.mkdir(parents=True);before={}
for r in v['spec']['resources']:
    p=leaf/('adopted'+r['suffix']);shutil.copy2(r['source'],p)
    if os.name=='nt' and r['metadata'] and r['metadata']['file_type']==1:
        with open(str(p)+':notes','wb') as f:f.write(b'preserve source ADS')
    os.utime(p,ns=(r['expected']['mtime_ns'],r['expected']['mtime_ns']))
    before[str(p)]=files.fingerprint(p)
value=perform(v['cat'],v['spec']);assert value['result']['skipped'] and Path(value['path']).stem=='adopted';assert all(files.matches(p,meta) for p,meta in before.items());verify(v,value)
passed('A complete unindexed duplicate is adopted with original destination file identities, plus atomic new native folder/photo/pair records')
v=setup();leaf=Path(v['spec']['target_path']);leaf.mkdir(parents=True);existing={}
for resource in v['spec']['resources']:
    p=leaf/('fixture-0'+resource['suffix']);shutil.copy2(resource['source'],p)
    if os.name=='nt' and resource['metadata'] and resource['metadata']['file_type']==1:
        with open(str(p)+':notes','wb') as f:f.write(b'preserve source ADS')
    os.utime(p,ns=(resource['expected']['mtime_ns']+3000000000,resource['expected']['mtime_ns']+3000000000));existing[str(p)]=files.fingerprint(p)
value=perform(v['cat'],v['spec']);assert not value['result']['skipped'] and Path(value['path']).stem=='fixture-0(1)';verify(v,value)
assert all(files.matches(p,meta) for p,meta in existing.items())
with v['cat'].db('one') as c:
    row=c.execute('SELECT created_at,modified_at FROM afiles WHERE id=?',(value['file_id'],)).fetchone();physical=Path(value['path']).stat();assert row['created_at']==int(getattr(physical,'st_birthtime',physical.st_ctime)) and row['modified_at']==int(physical.st_mtime)
passed('Unindexed byte-identical files with different file times stay intact; a separate complete copy records its actual disk dates and identity')
v=setup();leaf=Path(v['spec']['target_path']);leaf.mkdir(parents=True);(leaf/'fixture-0.jpg').write_bytes(Path(v['spec']['file_path']).read_bytes());value=perform(v['cat'],v['spec']);assert Path(value['path']).stem=='fixture-0(1)';verify(v,value)
passed('An incomplete JPG-only collision cannot hide a missing MOV/XMP; one full renamed family imports and the old JPG survives')
v=setup();v['spec']['organize']['capture_overrides']=[dict(resource=0,seconds=-1)];(v['intent']/'prepared.json').write_text(json.dumps(dict(origin='photo-fusion-organize-input-v1',library='one',batch=v['spec']['organize']['batch'],base_path=str(v['target']),base_folder_id=2,album_id=2,requests=[v['spec']])),encoding='utf-8')
value=perform(v['cat'],v['spec']);verify(v,value)
with v['cat'].db('one',True) as c:
    assert tuple(c.execute('SELECT manual_seconds,source_seconds FROM fusion_capture_time WHERE file_id=?',(value['file_id'],)).fetchone())==(-1,0)
    c.execute('UPDATE afiles SET taken_date=11 WHERE id=?',(value['file_id'],));assert c.execute('SELECT taken_date FROM afiles WHERE id=?',(value['file_id'],)).fetchone()[0]==-1
passed('Copied manual capture time keeps native scan-source separately and survives a later source timestamp refresh')
v=setup();enqueue(v['cat'],v['spec']);cancel(v['cat'],v['spec']['organize']['batch'],'one');recover(v['cat'])
with v['cat'].db('one') as c:assert c.execute('SELECT phase FROM fusion_file_operations').fetchone()[0]=='cancelled'
assert not (v['target']/'1970').exists() and all(files.matches(p,m) for p,m in v['original'].items())
new=json.loads(json.dumps(v['spec']));new['operation_id']=str(uuid.uuid4())
try:perform(v['cat'],new)
except FileOperationError:pass
else:raise AssertionError('cancelled input intent must not enqueue new families')
passed('Persistent batch cancel stops accepted and unaccepted work across recovery without creating dates or changing sources')

for mode in ['sql-failure','late-leaf','base-replaced','policy-changed','cancel-copy','source-revision']:
    v=setup();cat=v['cat'];spec=v['spec'];leaf=Path(spec['target_path'])
    if mode=='source-revision':
        with cat.db('one') as c:
            row=c.execute('SELECT a.id,a.folder_id,a.name,i.token,v.value AS revision FROM afiles a JOIN fusion_file_incarnations i ON i.file_id=a.id JOIN fusion_photo_versions v ON v.file_id=a.id WHERE a.id=1').fetchone();spec['organize']['source_refs']=[dict(row)]
        data=json.loads((v['intent']/'prepared.json').read_text());data['requests']=[spec];(v['intent']/'prepared.json').write_text(json.dumps(data),encoding='utf-8')
    def checkpoint(point):
        if mode=='late-leaf' and point=='organize_dir_published:0':leaf.mkdir();(leaf/'user-note.txt').write_bytes(b'keep a late directory and its contents')
        if mode=='base-replaced' and point=='marked':v['target'].rename(v['home']/'saved-target');v['target'].mkdir()
        if point!='copied:0':return
        if mode=='sql-failure':
            with cat.db('one',True) as c:c.execute("CREATE TRIGGER date_insert_fail BEFORE INSERT ON afiles WHEN NEW.folder_id>2 BEGIN SELECT RAISE(FAIL,'injected failure');END")
        elif mode=='policy-changed':
            with cat.db('one',True) as c:c.execute('UPDATE albums SET file_types=1 WHERE id=2')
        elif mode=='cancel-copy':cancel(cat,spec['organize']['batch'],'one')
        elif mode=='source-revision':
            with cat.db('one',True) as c:c.execute("UPDATE afiles SET comments='concurrent edit' WHERE id=1")
    try:perform(cat,spec,checkpoint)
    except FileOperationError:pass
    else:
        assert mode=='late-leaf'
    assert all(files.matches(p,m) for p,m in v['original'].items())
    if mode=='late-leaf':assert (leaf/'user-note.txt').read_bytes()==b'keep a late directory and its contents'
    if mode not in ('late-leaf','base-replaced'):assert not leaf.exists()
    passed(mode+' validates or rolls back date publication without deleting original or newly added user data')

for point in ['prepared','marked','organize_dir_unowned:0','organize_dir_owned:0','organize_dir_published:0','organize_dir_published:1','copy_created:0','copied:0','moving','moved:0','committed','done_recorded','done']:
    v=setup();request=v['home']/'request.json';request.write_text(json.dumps(dict(config=v['cfg'],request=v['spec'])),encoding='utf-8')
    child=subprocess.run([sys.executable,str(Path(__file__)),'--child',str(request),point],capture_output=True);assert child.returncode==77,(point,child.stderr[-1800:])
    recover(v['cat']);value=perform(v['cat'],v['spec']);verify(v,value);crashes.append(point)
passed('Thirteen actual child exits, including mkdir-before-ID and pre/post catalog commit, recover one complete paired date import')
(W.parent/'organize-state-report.json').write_text(json.dumps(dict(passed=True,checks=checks,crashPoints=crashes,scope=__doc__),indent=2),encoding='utf-8')
