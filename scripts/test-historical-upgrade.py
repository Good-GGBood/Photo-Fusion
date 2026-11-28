"""Old shipped frozen backends and historical-schema generated databases.

File/folder journals are created by actual 0.56/0.58/0.60/0.63 Python 3.11
distributions, exit at real checkpoints, then recover with current Python 3.13.
Analysis history/control is checked without inference; vector bytes are sentinels.
No personal database, native desktop migration, phone or full-history claim.
"""
from pathlib import Path,PurePosixPath
import argparse,ast,hashlib,importlib.util,json,os,re,sqlite3,stat,struct,subprocess,sys,time,uuid
ROOT=Path(__file__).resolve().parents[1]
OUT=Path('C:/PhotoFusion/outputs')
GIT='C:/Users/Example/.cache/codex-runtimes/codex-primary-runtime/dependencies/native/git/cmd/git.exe'

def sha(path):
    with Path(path).open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()
def encoded(value):
    if isinstance(value,bytes):return dict(blobHex=value.hex())
    return value
def row_dict(row):return {k:encoded(row[k]) for k in row.keys()}
def own(path):
    path=Path(path).absolute();boundary=(ROOT/'work').resolve()
    if path==boundary or not path.is_relative_to(boundary):raise ValueError('Use generated project work only')
    for ancestor in (path,*path.parents):
        if ancestor==boundary:break
        try:s=ancestor.lstat()
        except FileNotFoundError:continue
        if stat.S_ISLNK(s.st_mode) or getattr(s,'st_file_attributes',0)&0x400:raise ValueError('Generated roots must not traverse links')
    return path
def load_spec(path):
    path=own(path);data=json.loads(path.read_text(encoding='utf-8'));home=own(data['home'])
    assert path.parent==home and Path(data['database']).parent==home
    assert Path(data['target']).parent==Path(data['external'])/home.name
    marker=json.loads((Path(data['external'])/'.photo-fusion-generated-qa.json').read_text(encoding='utf-8'))
    assert marker['origin']=='historical-backend-qa-v1' and marker['generatedOnly']
    return data
def task_rows(cat):
    with cat.state() as c:return [row_dict(r) for r in c.execute('SELECT * FROM analysis_jobs ORDER BY id')]
def metadata(cat):
    with cat.db('one') as c:
        photo=row_dict(c.execute('SELECT * FROM afiles WHERE id=1').fetchone())
        tables={name:[row_dict(r) for r in c.execute('SELECT * FROM '+name+' ORDER BY 1,2')] for name in ['atags','afile_tags','acollections','acollections_files']}
    return dict(photo=photo,tables=tables)

def old_child(spec_path):
    data=load_spec(spec_path);runtime=Path(data['runtime']).resolve()
    assert sys.version_info[:2]==(3,11) and Path(sys.executable).resolve()==runtime/'librephotos.exe'
    from PIL import Image
    from fusion_catalog import Catalog
    from fusion_local_files import ORIGIN,perform
    import fusion_file_io as files
    import fusion_folder_io as trees
    import fusion_analysis as analysis
    import fusion_analysis_plan as plans
    import fusion_semantic
    for module in ['fusion_catalog','fusion_local_files','fusion_file_io','fusion_analysis','fusion_semantic']:
        assert Path(sys.modules[module].__file__).resolve().parent==runtime,module
    source_root=Path(data['schemaRoot'])
    creator=source_root/'scripts/test-desktop-host.py'
    tree=ast.parse(creator.read_text(encoding='utf-8-sig'))
    function=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='database')
    scope=dict(ROOT=source_root,Path=Path,sqlite3=sqlite3,re=re,Image=Image,os=os,json=json,time=time)
    exec(compile(ast.Module(body=[function],type_ignores=[]),str(creator),'exec'),scope)
    home=Path(data['home']);source=home/'p';source.mkdir();upload=home/'u';upload.mkdir()
    scope['database'](Path(data['database']),source,upload)
    cfg=dict(enabled=False,statePath=str(home/'host.db'),currentLibrary='one',cachePath=str(home/'cache'),
             libraries=[dict(id='one',name='Generated historical library',database=data['database'],uploadPath=str(upload))])
    cat=Catalog(cfg);target=Path(data['target'])
    with cat.db('one',True) as c:
        c.execute("INSERT INTO albums(id,name,path,file_types,excluded_folders) VALUES(3,'Generated target',?,7,'[]')",(str(target),))
        c.execute("INSERT INTO afolders(id,album_id,name,path) VALUES(3,3,'Generated target',?)",(str(target),))
        for identifier,name in c.execute('SELECT id,name FROM afiles').fetchall():
            c.execute('UPDATE afiles SET modified_at=? WHERE id=?',(int((source/name).stat().st_mtime),identifier))
        c.execute('UPDATE afiles SET embeds=?,is_favorite=1,comments=? WHERE id=1',(struct.pack('<512f',*([.25,.5]*256)),'旧版生成说明 preserved'))
    if data['kind']=='folder':
        folder=source/'Trip';folder.mkdir();(folder/'Empty').mkdir()
        (source/'fixture-0.jpg').rename(folder/'fixture-0.jpg')
        (folder/'unknown.txt').write_bytes(b'generated unindexed historical content')
        (folder/'.hidden-qa').write_bytes(b'generated hidden companion')
        Path(str(folder)+':qa').write_bytes(b'historical folder stream')
        with cat.db('one',True) as c:
            c.execute("INSERT INTO afolders(id,album_id,name,path) VALUES(4,1,'Trip',?)",(str(folder),))
            c.execute('UPDATE afiles SET folder_id=4 WHERE id=1')
        source=folder
    else:source=source/'fixture-0.jpg'
    photo=source/'fixture-0.jpg' if data['kind']=='folder' else source
    Path(str(photo)+':qa').write_bytes(b'historical primary named stream')
    analysis.schema(cat)
    photos=cat.photos()
    done=analysis.enqueue(cat,'one',0,photos)
    with cat.state() as c:
        head=plans.head(c,done['id'])
        c.execute("UPDATE analysis_jobs SET state='done',cursor=?,finished=?,lease=NULL WHERE id=?",(head['plan_count'],int(time.time()),done['id']))
    cancelled=analysis.enqueue(cat,'one',0,photos);analysis.cancel(cat,cancelled['id'],{'one'},include_errors=False)
    pending=analysis.enqueue(cat,'one',0,photos)
    with cat.state() as c:
        c.execute('UPDATE analysis_jobs SET cursor=1,updated=0 WHERE id=?',(pending['id'],))
        c.execute('INSERT OR REPLACE INTO settings VALUES (?,?)',('historical_acceptance_opaque',' { "text":"生成历史字段", "n":123456789012345678901234567890, "float":-0.0 } '))
    cat.save_grant(7,['one'],'one',True,dict(upload=True,edit=True,delete=False))
    p=cat.photos(only_id=1)[0]
    with cat.state() as c:
        opaque=c.execute('SELECT value FROM settings WHERE key=?',('historical_acceptance_opaque',)).fetchone()[0]
        plan_items=[row_dict(r) for r in c.execute('SELECT * FROM analysis_plan_items WHERE job_id=? ORDER BY position',(pending['id'],))]
    before=dict(config=cfg,source=str(source),destination=str(target/source.name),uuid=p['uuid'],incarnation=p['incarnation'],
                metadata=metadata(cat),fileFingerprint=files.fingerprint(photo),tree=trees.inventory(source) if data['kind']=='folder' else None,
                analysisJobs=task_rows(cat),pendingId=pending['id'],pendingUuid=pending['job_id'],pendingItems=plan_items,
                opaque=opaque,grant=cat.grant(7),python=sys.version,sqlite=sqlite3.sqlite_version,
                actualOldModuleHashes={name:sha(runtime/name) for name in ['fusion_catalog.py','fusion_local_files.py','fusion_semantic.py','fusion_analysis_plan.sql']},
                historicalSchemaSha256=sha(source_root/'src-tauri/src/t_sqlite.rs'),historicalCreatorSha256=sha(creator))
    (home/'old-snapshot.json').write_text(json.dumps(before,indent=2),encoding='utf-8')
    request=dict(origin=ORIGIN,library='one',operation_id=str(uuid.uuid4()),action='move',target_folder_id=3,target_path=str(target),policy='keep_both')
    if data['kind']=='folder':request.update(scope='folder',folder_id=4,folder_path=str(source),target_album_id=3)
    else:request.update(file_id=1,file_path=str(source))
    (home/'request.json').write_text(json.dumps(request),encoding='utf-8')
    perform(cat,request,lambda stage:os._exit(77) if stage==data['checkpoint'] else None)
    raise AssertionError('Old child did not exit at its real journal checkpoint')

def current_child(spec_path):
    data=load_spec(spec_path);home=Path(data['home']);before=json.loads((home/'old-snapshot.json').read_text(encoding='utf-8'))
    sys.path.insert(0,str(ROOT/'deployment/librephotos'))
    from fusion_catalog import Catalog
    from fusion_local_files import recover,perform
    from fusion_file_execution import marker_path
    from fusion_native import NativeUnavailable
    import fusion_file_io as files
    import fusion_folder_io as trees
    import fusion_analysis as analysis
    import fusion_analysis_plan as plans
    cat=Catalog(before['config']);states=recover(cat);assert states==['done'],states
    request=json.loads((home/'request.json').read_text(encoding='utf-8'))
    assert perform(cat,request)['task']['state']=='done'
    assert not Path(before['source']).exists() and not marker_path(cat,'one').exists()
    destination=Path(before['destination'])
    if data['kind']=='folder':assert trees.matches(destination,before['tree'],False)
    else:assert files.matches(destination,before['fileFingerprint'],False)
    photo=cat.photos(only_id=1)[0]
    assert photo['uuid']==before['uuid'] and photo['incarnation']==before['incarnation']
    after=metadata(cat)
    changing={'name','name_pinyin','folder_id','inode','last_scan_time'}
    for key,value in before['metadata']['photo'].items():
        if key not in changing:assert after['photo'][key]==value,key
    assert after['tables']==before['metadata']['tables']
    assert cat.grant(7)==before['grant']
    analysis.schema(cat)
    current_jobs=task_rows(cat)
    assert current_jobs==before['analysisJobs']
    with cat.state() as c:
        assert c.execute('SELECT value FROM settings WHERE key=?',('historical_acceptance_opaque',)).fetchone()[0]==before['opaque']
        items=[row_dict(r) for r in c.execute('SELECT * FROM analysis_plan_items WHERE job_id=? ORDER BY position',(before['pendingId'],))]
    assert items==before['pendingItems']
    # The remaining source is real and unchanged. An absent engine must leave
    # the old UUID/cursor retryable, without replacing its already stored vector.
    try:analysis._step(cat);raise AssertionError('No native bridge was supplied')
    except NativeUnavailable:pass
    with cat.state() as c:
        pending=plans.head(c,before['pendingId'])
    assert pending['state']=='pending' and pending['cursor']==1 and pending['job_id']==before['pendingUuid']
    assert metadata(cat)['photo']['embeds']==before['metadata']['photo']['embeds']
    analysis.cancel(cat,before['pendingId'],{'one'},include_errors=False)
    with cat.state() as c:
        pending=plans.head(c,before['pendingId'])
        items=[row_dict(r) for r in c.execute('SELECT * FROM analysis_plan_items WHERE job_id=? ORDER BY position',(before['pendingId'],))]
    with cat.db('one') as c:
        receipt=dict(c.execute('SELECT phase,plan FROM fusion_file_operations').fetchone())
    assert pending['state']=='cancelled' and pending['cursor']==1 and items==before['pendingItems']
    assert task_rows(cat)[:2]==before['analysisJobs'][:2]
    plan=json.loads(receipt['plan'])
    private=[]
    if data['kind']=='folder':private=[plan[k] for k in ['temporary','parked','backup']]
    else:private=[r[k] for r in plan['resources'] for k in ['temporary','parked','rollback_parked']]
    assert not any(files.lexists(p) for p in private)
    report=dict(passed=True,oldVersion=data['version'],kind=data['kind'],checkpoint=data['checkpoint'],
                oldPython=before['python'],currentPython=sys.version,currentSqlite=sqlite3.sqlite_version,
                samePhotoUuid=True,sameIncarnation=True,metadataAndVectorBytesPreserved=True,grantAndOpaqueSettingPreserved=True,
                completedHistoryUnchanged=True,pendingUuidCursorAndEntriesPreserved=True,unavailableEngineStayedRetryable=True,
                cancellationPreservedProgress=True,privatePathsCleaned=True,actualOldProcessExit=77,generatedOnly=True,
                inferencePerformed=False,oldModuleHashes=before['actualOldModuleHashes'],
                currentModuleHashes={n:sha(ROOT/'deployment/librephotos'/n) for n in ['fusion_catalog.py','fusion_local_files.py','fusion_semantic.py','fusion_analysis_plan.sql']})
    (home/'report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print(json.dumps(dict(passed=True,version=data['version'],kind=data['kind'],checkpoint=data['checkpoint'])),flush=True)

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work',type=Path,default=ROOT/'work/h65')
    parser.add_argument('--sources',type=Path,default=ROOT/'work/history-20261127')
    parser.add_argument('--external',type=Path,required=True)
    parser.add_argument('--current-child',type=Path)
    args=parser.parse_args()
    if args.current_child:current_child(args.current_child);return
    work=own(args.work);sources=own(args.sources)
    if work.exists():raise ValueError('Preserve previous historical evidence; choose a fresh root')
    external=Path(args.external).absolute()
    if not re.fullmatch(r'D:\\PhotoFusionHistory-20261127-[0-9a-f]{8}',str(external)) or not external.is_dir() or any(external.iterdir()):
        raise ValueError('Provision an explicit empty generated D-volume root')
    if external.is_symlink() or getattr(external.lstat(),'st_file_attributes',0)&0x400 or external.stat().st_dev==ROOT.stat().st_dev:raise ValueError('Use an ordinary different volume')
    work.mkdir()
    (external/'.photo-fusion-generated-qa.json').write_text(json.dumps(dict(origin='historical-backend-qa-v1',generatedOnly=True)),encoding='utf-8')
    for name in ['src-tauri/src/t_sqlite.rs','scripts/test-desktop-host.py']:
        target=sources/'0.60.0'/name;target.parent.mkdir(parents=True,exist_ok=True)
        if not target.exists():target.write_bytes(subprocess.check_output([GIT,'show','bb54d27e4379d59cabe2b361fbf8afb549a74fee:'+name],cwd=ROOT))
    loader=importlib.util.spec_from_file_location('cross',ROOT/'scripts/test-cross-volume-acceptance.py')
    sys.path.insert(0,str(ROOT/'scripts'));cross=importlib.util.module_from_spec(loader);loader.loader.exec_module(cross)
    report=dict(passed=False,cases=[],versions=['0.56.0','0.58.0','0.60.0','0.63.0'],generatedOnly=True,scope=__doc__,externalRoot=str(external))
    try:
        for version in report['versions']:
            runtime=OUT/f'Photo-Fusion-{version}-Windows-x64/librephotos'
            manifest={r['path']:r for r in json.loads((runtime.parent/'manifest.json').read_text(encoding='utf-8-sig'))}
            for name in ['librephotos.exe','fusion_catalog.py','fusion_local_files.py','fusion_semantic.py','fusion_analysis_plan.sql']:
                assert sha(runtime/name)==manifest['librephotos/'+name]['sha256']
            for secret in ['.env','host-private.json','credentials.json','receiver.json']:
                assert not (runtime/secret).exists(),'Refuse a runtime with external private configuration'
            for kind,points in [('file',['copy_created:0','moved:0','committed']),('folder',['copy_created:0','published','committed'])]:
                for checkpoint in points:
                    home=work/(version.replace('.','')+'-'+uuid.uuid4().hex[:6]);home.mkdir()
                    target=external/home.name/'t';target.mkdir(parents=True)
                    data=dict(home=str(home),database=str(home/'c.db'),target=str(target),external=str(external),
                              version=version,kind=kind,checkpoint=checkpoint,runtime=str(runtime),schemaRoot=str(sources/version))
                    assert len(str(home/'p'))+65<260,'Keep the old-runtime fixture outside unrelated MAX_PATH cases'
                    spec=home/'input.json';spec.write_text(json.dumps(data),encoding='utf-8')
                    bundled=ROOT/'src-tauri/resources/mobile/python/python.exe'
                    env=cross.isolated_environment(home/'profile',bundled)
                    env.update(DJANGO_SETTINGS_MODULE='librephotos.settings.standalone',FUSION_HISTORY_INPUT=str(spec),
                               FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',
                               FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
                    photos=home/'django-photos';photos.mkdir()
                    code="import runpy,os;runpy.run_path("+repr(str(Path(__file__).resolve()))+")['old_child'](os.environ['FUSION_HISTORY_INPUT'])"
                    old=subprocess.run([str(runtime/'librephotos.exe'),'--data-dir',str(home/'django-data'),'--photos',str(photos),'manage','shell','-c',code],
                                       env=env,cwd=home,capture_output=True,timeout=90)
                    (home/'old-child.log').write_bytes(old.stdout+old.stderr)
                    assert old.returncode==77,(version,kind,checkpoint,old.returncode,old.stderr[-2000:])
                    current=subprocess.run([str(bundled),'-B',str(Path(__file__).resolve()),'--external',str(external),'--current-child',str(spec)],
                                           env=env,cwd=ROOT,capture_output=True,timeout=90)
                    (home/'current-child.log').write_bytes(current.stdout+current.stderr)
                    assert not current.returncode,(version,kind,checkpoint,current.stderr[-2500:])
                    value=json.loads((home/'report.json').read_text(encoding='utf-8'));assert value['passed'];report['cases'].append(value)
                    print(json.dumps(dict(passed=True,version=version,kind=kind,checkpoint=checkpoint,completed=len(report['cases']))),flush=True)
        report['passed']=True
    finally:
        (work/'report.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(dict(passed=True,versions=4,actualOldExits=len(report['cases']))),flush=True)
if __name__=='__main__':main()
