"""Actual shipped old adapters, process exits and current native ONNX recovery.

Generated current native catalogs plus task DBs created by the old backends;
not historical native desktop/profile migration or natural-photo quality.
Counters transparently call the real encoder; no inference result is stubbed.
"""
from pathlib import Path
import argparse,hashlib,json,os,sqlite3,stat,subprocess,sys,time,uuid
ROOT=Path(__file__).resolve().parents[1]
OUT=Path('C:/PhotoFusion/outputs')
VERSIONS=['0.55.0','0.56.0','0.58.0','0.60.0','0.63.0','0.64.0']
CURRENT=OUT/'Photo-Fusion-0.65.0-Windows-x64/librephotos'

def sha(path):
    with Path(path).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def read(path):return json.loads(Path(path).read_text(encoding='utf-8-sig'))
def write(path,value):Path(path).write_text(json.dumps(value,indent=2)+'\n',encoding='utf-8')
def ordinary(path):return Path(str(path).removeprefix('\\\\?\\')).absolute()
def own(path):
    path=ordinary(path);boundary=(ROOT/'work').resolve()
    if path==boundary or not path.is_relative_to(boundary):raise ValueError('Use generated project work only')
    for parent in (path,*path.parents):
        if parent==boundary:break
        try:s=parent.lstat()
        except FileNotFoundError:continue
        if stat.S_ISLNK(s.st_mode) or getattr(s,'st_file_attributes',0)&0x400:raise ValueError('Linked generated roots are protected')
    return path
def modules(runtime):
    runtime=Path(runtime).resolve()
    assert runtime in [(ROOT/'deployment/librephotos').resolve(),CURRENT.resolve(),*((OUT/f'Photo-Fusion-{v}-Windows-x64/librephotos').resolve() for v in VERSIONS)]
    sys.path.insert(0,str(runtime))
    from fusion_catalog import Catalog
    import fusion_analysis as analysis
    import fusion_semantic as semantic
    import fusion_analysis_plan as plans
    for module in [analysis,semantic,plans]:assert Path(module.__file__).resolve().parent==runtime
    return Catalog,analysis,semantic,plans
def metadata(cat):
    with cat.db('one') as c:return [dict(r) for r in c.execute('SELECT id,folder_id,name,size,modified_at,comments,is_favorite FROM afiles ORDER BY id')]
def blobs(cat,library='one'):
    with cat.db(library) as c:return {r['id']:r['embeds'] for r in c.execute('SELECT id,embeds FROM afiles')}
def spec_read(path):
    path=own(path);data=read(path);home=own(data['home']);assert path.parent==home
    assert read(own(data['root'])/'generated.json')['origin']=='native-upgrade-qa-v1'
    cfg=data['config'];own(cfg['statePath']);own(cfg['cachePath'])
    for lib in cfg['libraries']:own(lib['database']);own(lib['uploadPath'])
    return data

def old_child(path):
    data=spec_read(path);runtime=Path(data['oldRuntime'])
    assert sys.version_info[:2]==(3,11) and os.path.samefile(sys.executable,runtime/'librephotos.exe')
    Catalog,analysis,semantic,plans=modules(runtime);cat=Catalog(data['config']);photos=cat.photos({'libraries':'["one"]'})
    assert len(photos)==3 and all(v is None for v in blobs(cat).values())
    before=metadata(cat);job=analysis.enqueue(cat,'one',0,photos);calls=0;real=semantic.image_analysis
    def encoder(*args,**kwargs):
        nonlocal calls
        calls+=1;return real(*args,**kwargs)
    semantic.image_analysis=encoder
    def snapshot(exit_code):
        with cat.state() as c:
            head=plans.head(c,job['id']);entries=[json.loads(r[0]) for r in c.execute('SELECT payload FROM analysis_plan_items WHERE job_id=? ORDER BY position',(job['id'],))]
            seen=dict(c.execute('SELECT * FROM analysis_seen WHERE library=? AND file_id=?',('one',entries[0]['id'])).fetchone())
        first=blobs(cat)[entries[0]['id']];assert first and len(first)==2048
        assert head['state']=='running' and head['cursor']==(0 if exit_code==78 else 1)
        assert calls==(1 if exit_code==78 else 2)
        if exit_code==79:assert blobs(cat)[entries[1]['id']] is None
        write(Path(data['home'])/'old.json',dict(jobId=job['id'],uuid=job['job_id'],cursor=head['cursor'],entries=entries,
            firstVectorSha256=hashlib.sha256(first).hexdigest(),firstId=entries[0]['id'],metadata=before,
            photoUuids={str(p['id']):p['uuid'] for p in photos},firstSeen=seen,actualEncoderCalls=calls,exitCode=exit_code,
            python=sys.version,moduleHashes={n:sha(runtime/n) for n in ['fusion_analysis.py','fusion_semantic.py','fusion_analysis_plan.py','fusion_analysis_plan.sql']}))
        os._exit(exit_code)
    if data['checkpoint']=='after-vector-before-finish':
        semantic._finish=lambda *args,**kwargs:snapshot(78)
        analysis._step(cat)
    else:
        assert analysis._step(cat)
        with cat.state() as c:assert plans.head(c,job['id'])['cursor']==1
        def after_actual(*args,**kwargs):encoder(*args,**kwargs);snapshot(79)
        semantic.image_analysis=after_actual;analysis._step(cat)
    raise AssertionError('Old process did not exit at the requested real boundary')

def current_child(path):
    data=spec_read(path);home=Path(data['home']);old=read(home/'old.json')
    if data['currentMode']=='frozen':
        assert sys.version_info[:2]==(3,11) and os.path.samefile(sys.executable,CURRENT/'librephotos.exe');runtime=CURRENT
    else:
        assert sys.version_info[:2]==(3,13) and os.path.samefile(sys.executable,ROOT/'src-tauri/resources/mobile/python/python.exe');runtime=ROOT/'deployment/librephotos'
    Catalog,analysis,semantic,plans=modules(runtime);cat=Catalog(data['config']);analysis.schema(cat)
    with cat.state() as c:
        head=plans.head(c,old['jobId']);assert head['job_id']==old['uuid'] and head['cursor']==old['cursor'] and head['state']=='running'
        c.execute('UPDATE analysis_jobs SET updated=0 WHERE id=?',(old['jobId'],))
    real=semantic.image_analysis;calls=0
    def encoder(*args,**kwargs):
        nonlocal calls
        calls+=1;return real(*args,**kwargs)
    semantic.image_analysis=encoder
    for _ in range(8):
        if not analysis._step(cat):break
    else:raise AssertionError('Same old task did not drain')
    with cat.state() as c:
        head=plans.head(c,old['jobId'],public=True)
        entries=[json.loads(r[0]) for r in c.execute('SELECT payload FROM analysis_plan_items WHERE job_id=? ORDER BY position',(old['jobId'],))]
        assert c.execute('SELECT count(*) FROM analysis_jobs').fetchone()[0]==1
    assert head['state']=='done' and head['cursor']==head['plan_count']==3 and head['job_id']==old['uuid'] and calls==2,head
    assert entries==old['entries'] and metadata(cat)==old['metadata']
    assert {str(p['id']):p['uuid'] for p in cat.photos({'libraries':'["one"]'})}==old['photoUuids']
    vectors=blobs(cat);assert all(v and len(v)==2048 for v in vectors.values())
    assert hashlib.sha256(vectors[old['firstId']]).hexdigest()==old['firstVectorSha256']
    wire=analysis.wire(head,None);assert wire['finished'] and not wire['failed'] and wire['progress_current']==wire['progress_target']==3
    report=dict(passed=True,oldVersion=data['version'],checkpoint=data['checkpoint'],oldProcessExit=old['exitCode'],
        oldEncoderCalls=old['actualEncoderCalls'],currentEncoderCalls=calls,firstCompletedVectorPreserved=True,
        sameTaskUuidAndEntries=True,metadataAndPhotoUuidsPreserved=True,dimensions=512,actualOnnx=True,
        oldPython=old['python'],currentPython=sys.version,currentMode=data['currentMode'],
        explicitLeaseExpiry=True,naturalLeaseWait=False,oldModuleHashes=old['moduleHashes'],
        currentModuleHashes={n:sha(runtime/n) for n in ['fusion_analysis.py','fusion_semantic.py','fusion_analysis_plan.py','fusion_analysis_plan.sql']})
    write(home/'report.json',report);print(json.dumps(dict(passed=True,version=data['version'],checkpoint=data['checkpoint'],actualCurrentEncodes=calls)),flush=True)

def audit_runtime(runtime):
    manifest=read(runtime.parent/'manifest.json');rows={r['path']:r for r in manifest};count=0
    for name in ['.env','host-private.json','credentials.json','receiver.json']:assert not (runtime/name).exists()
    for name,row in rows.items():
        if not name.startswith('librephotos/'):continue
        p=Path(name)
        if p.suffix in ('.exe','.dll','.pyd') or p.name.startswith('fusion') and p.suffix in ('.py','.sql','.json'):
            assert sha(runtime.parent/name)==row['sha256'],(runtime,name);count+=1
    return dict(runtime=runtime.parent.name,filesChecked=count,manifestSha256=sha(runtime.parent/'manifest.json'))

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--binary',type=Path);parser.add_argument('--work',type=Path)
    parser.add_argument('--child',type=Path);parser.add_argument('--mode',choices=['old','current'])
    args=parser.parse_args()
    if args.child:
        (old_child if args.mode=='old' else current_child)(args.child);return
    assert args.binary and args.work
    binary=args.binary.resolve();home=own(args.work)
    assert home.is_relative_to(ROOT/'work/phase7') and not home.exists();home.mkdir(parents=True)
    write(home/'generated.json',dict(origin='native-upgrade-qa-v1',generatedOnly=True))
    from PIL import Image
    Catalog,analysis,semantic,plans=modules(ROOT/'deployment/librephotos')
    from fusion_native import call
    native=home/'n';native.mkdir()
    for lib in ['one','two']:
        upload=native/lib/'upload';upload.mkdir(parents=True)
        for n,color in enumerate(['red','green','blue']):Image.new('RGB',(320,240),color).save(upload/(str(n)+'.bmp'))
    spec=home/'native-spec.json';write(spec,dict(work=str(native),resources=str(ROOT/'src-tauri/resources/models')))
    env=dict(os.environ,FUSION_SEMANTIC_FIXTURE=str(spec),PATH=str(binary.parent.parent)+os.pathsep+os.environ['PATH'])
    log=(home/'native.log').open('xb')
    process=subprocess.Popen([str(binary),'t_cloud::semantic_fixture::shared_semantic_real_native_fixture_service','--exact','--ignored','--nocapture','--test-threads=1'],cwd=ROOT/'src-tauri',env=env,stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
    report=dict(passed=False,cases=[],generatedOnly=True,scope=__doc__,nativeBinarySha256=sha(binary))
    try:
        end=time.monotonic()+180;ready_path=native/'native-ready-private.json'
        while not ready_path.exists():
            assert process.poll() is None,'Native fixture failed; inspect native.log'
            if time.monotonic()>end:raise TimeoutError('Native model startup')
            time.sleep(.2)
        ready=read(ready_path)
        for lib in ready['libraries']:lib['database']=str(ordinary(lib['database']))
        cfg=dict(enabled=False,statePath='',currentLibrary='one',cachePath=ready['cachePath'],libraries=ready['libraries'],nativeBridge=ready['nativeBridge'])
        status=call(cfg,'status');assert status['version']=='0.65.0' and status['loaded'] and len(status['vision_key'])==64
        report.update(nativeVersion=status['version'],visionKey=status['vision_key'],runtimeAudit=[audit_runtime(OUT/f'Photo-Fusion-{v}-Windows-x64/librephotos') for v in VERSIONS+['0.65.0']])
        originals={str(p):sha(p) for lib in ['one','two'] for p in (native/lib/'upload').glob('*.bmp')}
        for version in VERSIONS:
            for checkpoint,mode in [('after-vector-before-finish','bundled'),('after-next-real-encode','frozen')]:
                case=home/(version.replace('.','')+'-'+mode);case.mkdir();config=dict(cfg,statePath=str(case/'h.db'))
                with sqlite3.connect(config['libraries'][0]['database']) as c:
                    c.execute('UPDATE afiles SET embeds=NULL');c.execute("UPDATE afiles SET is_favorite=1,comments='生成原生升级说明' WHERE id=1")
                data=dict(root=str(home),home=str(case),config=config,version=version,checkpoint=checkpoint,currentMode=mode,oldRuntime=str(OUT/f'Photo-Fusion-{version}-Windows-x64/librephotos'))
                case_spec=case/'input-private.json';write(case_spec,data)
                child_env=dict(env,DJANGO_SETTINGS_MODULE='librephotos.settings.standalone',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
                child_env.pop('PHOTO_FUSION_HOST_CONFIG',None)
                code="import runpy;runpy.run_path("+repr(str(Path(__file__).resolve()))+")['old_child']("+repr(str(case_spec))+")"
                old=subprocess.run([str(Path(data['oldRuntime'])/'librephotos.exe'),'--data-dir',str(case/'d'),'--photos',str(native/'one/upload'),'manage','shell','-c',code],cwd=case,env=child_env,capture_output=True,timeout=150)
                (case/'old.log').write_bytes(old.stdout+old.stderr)
                expected=78 if mode=='bundled' else 79;assert old.returncode==expected,(version,checkpoint,old.returncode,old.stderr[-1600:])
                if mode=='bundled':command=[str(ROOT/'src-tauri/resources/mobile/python/python.exe'),'-I','-B',str(Path(__file__).resolve()),'--mode','current','--child',str(case_spec)]
                else:
                    code="import runpy;runpy.run_path("+repr(str(Path(__file__).resolve()))+")['current_child']("+repr(str(case_spec))+")"
                    command=[str(CURRENT/'librephotos.exe'),'--data-dir',str(case/'d-current'),'--photos',str(native/'one/upload'),'manage','shell','-c',code]
                child=subprocess.run(command,cwd=case,env=child_env,capture_output=True,timeout=150);(case/'current.log').write_bytes(child.stdout+child.stderr)
                assert not child.returncode,(version,checkpoint,child.stderr[-2200:])
                result=read(case/'report.json');assert result['passed'];report['cases'].append(result)
                print(json.dumps(dict(passed=True,oldVersion=version,checkpoint=checkpoint,completed=len(report['cases']))),flush=True)
        assert all(sha(Path(p))==digest for p,digest in originals.items())
        report.update(passed=True,actualOldProcessExits=len(report['cases']),originalBytesPreserved=True,
            currentCatalogSchema=True,oldTaskSchemasCreatedByShippedAdapters=True,historicalNativeDesktopMigration=False,
            nativeGui=False,physicalPhone=False,qualityBenchmark=False,newDependencies=False)
    finally:
        (native/'native.stop').write_text('stop',encoding='utf-8')
        try:process.wait(timeout=45)
        except subprocess.TimeoutExpired:
            subprocess.run(['taskkill','/PID',str(process.pid),'/T','/F'],capture_output=True,check=False);process.wait(timeout=10)
        log.close();write(home/'report.json',report)
    print(json.dumps(dict(passed=True,cases=len(report['cases']),actualOnnx=True)),flush=True)
if __name__=='__main__':main()
