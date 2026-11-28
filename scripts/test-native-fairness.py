"""Current real ONNX turns across two generated libraries and a fresh worker.

130 generated file paths in A (three colour sources and 127 hardlinks) and
three colour sources in B test scheduling,
not representative relevance or 130-photo encoding throughput. Each run encodes
three B originals and one A original, then cancels A while retaining its plan.
"""
from pathlib import Path
import argparse,importlib.util,json,os,sqlite3,subprocess,sys,time
ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('native_upgrade_fixture',ROOT/'scripts/test-native-upgrade.py')
fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
read=fixture.read;write=fixture.write;own=fixture.own;sha=fixture.sha;CURRENT=fixture.CURRENT

def observer(semantic):
    real_call=semantic.call;real_image=semantic.image_analysis;events=[];count=[0]
    def call(config,action,payload=None):
        result=real_call(config,action,payload)
        if action=='semantic_preview':events.append(dict(library=payload['library'],fileId=payload['file_id']))
        return result
    def image(*args,**kwargs):count[0]+=1;return real_image(*args,**kwargs)
    semantic.call=call;semantic.image_analysis=image
    return events,count

def finish(path):
    data=fixture.spec_read(path);runtime=CURRENT if data['mode']=='frozen' else ROOT/'deployment/librephotos'
    if data['mode']=='frozen':assert sys.version_info[:2]==(3,11) and os.path.samefile(sys.executable,CURRENT/'librephotos.exe')
    else:assert sys.version_info[:2]==(3,13)
    Catalog,analysis,semantic,plans=fixture.modules(runtime);cat=Catalog(data['config']);a,b=data['jobIds']
    with cat.state() as c:
        assert json.loads(c.execute('SELECT value FROM settings WHERE key=?',(semantic.SCHEDULER_KEY,)).fetchone()[0])==b
        before=[plans.head(c,n) for n in [a,b]]
    assert before[0]['plan_count']==128 and before[0]['cursor']==0 and before[1]['cursor']==2
    events,count=observer(semantic)
    for _ in range(3):assert analysis._step(cat)
    with cat.state() as c:heads=[plans.head(c,n) for n in [a,b]]
    assert heads[0]['plan_count']==130 and heads[0]['cursor']==1 and heads[1]['state']=='done' and heads[1]['cursor']==3
    assert [e['library'] for e in events]==['two','one'] and count[0]==2
    assert sum(v is not None for v in fixture.blobs(cat,'one').values())==1
    assert all(v and len(v)==2048 for v in fixture.blobs(cat,'two').values())
    assert [h['job_id'] for h in heads]==data['uuids']
    cancelled=analysis.cancel(cat,a,{'one'},include_errors=False)
    assert cancelled['state']=='cancelled' and cancelled['cursor']==1 and cancelled['plan_count']==130
    assert not analysis._step(cat)
    write(Path(data['home'])/'report.json',dict(passed=True,currentMode=data['mode'],currentPython=sys.version,
        preparationBatch=64,largePlan=130,smallPlan=3,firstWorkerActualEncodes=2,freshWorkerActualEncodes=count[0],
        freshWorkerPreviewOrder=events,smallCompletedBeforeLargeSecondEncode=True,largeCancelledCursor=1,largePlanPreserved=True,
        sameTaskUuids=True,actualOnnx=True,inferenceStubbed=False,qualityBenchmark=False,nativeGui=False,physicalPhone=False,
        moduleHashes={n:sha(runtime/n) for n in ['fusion_semantic.py','fusion_analysis_plan.sql']}))

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--binary',type=Path);parser.add_argument('--work',type=Path);parser.add_argument('--child',type=Path);args=parser.parse_args()
    if args.child:finish(args.child);return
    assert args.binary and args.work;binary=args.binary.resolve();home=own(args.work)
    assert home.is_relative_to(ROOT/'work/phase7') and not home.exists();home.mkdir(parents=True)
    write(home/'generated.json',dict(origin='native-upgrade-qa-v1',generatedOnly=True))
    from PIL import Image
    Catalog,analysis,semantic,plans=fixture.modules(ROOT/'deployment/librephotos')
    from fusion_native import call
    native=home/'n';native.mkdir()
    for lib in ['one','two']:
        upload=native/lib/'upload';upload.mkdir(parents=True)
        for n,color in enumerate(['red','green','blue']):Image.new('RGB',(320,240),color).save(upload/(str(n)+'.bmp'))
    native_spec=home/'native-spec.json';write(native_spec,dict(work=str(native),resources=str(ROOT/'src-tauri/resources/models')))
    env=dict(os.environ,FUSION_SEMANTIC_FIXTURE=str(native_spec),PATH=str(binary.parent.parent)+os.pathsep+os.environ['PATH'])
    log=(home/'native.log').open('xb')
    process=subprocess.Popen([str(binary),'t_cloud::semantic_fixture::shared_semantic_real_native_fixture_service','--exact','--ignored','--nocapture','--test-threads=1'],cwd=ROOT/'src-tauri',env=env,stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
    report=dict(passed=False,cases=[],scope=__doc__,generatedOnly=True,nativeBinarySha256=sha(binary))
    try:
        end=time.monotonic()+180;ready_file=native/'native-ready-private.json'
        while not ready_file.exists():
            assert process.poll() is None,'Inspect generated native.log'
            if time.monotonic()>end:raise TimeoutError('Native model startup')
            time.sleep(.2)
        ready=read(ready_file)
        for lib in ready['libraries']:lib['database']=str(fixture.ordinary(lib['database']))
        config=dict(enabled=False,statePath='',currentLibrary='one',libraries=ready['libraries'],cachePath=ready['cachePath'],nativeBridge=ready['nativeBridge'])
        status=call(config,'status');assert status['version']=='0.65.0' and status['loaded'];report.update(nativeVersion=status['version'],visionKey=status['vision_key'])
        database=config['libraries'][0]['database'];source=native/'one/upload'
        with sqlite3.connect(database) as c:
            query=c.execute('SELECT * FROM afiles ORDER BY id LIMIT 1');columns=[d[0] for d in query.description];values=list(query.fetchone())
            first=source/values[columns.index('name')]
            for n in range(4,131):
                name='bulk-'+str(n)+'.bmp';os.link(first,source/name);row=list(values);row[columns.index('id')]=n;row[columns.index('name')]=name;row[columns.index('embeds')]=None
                c.execute('INSERT INTO afiles('+','.join(columns)+') VALUES('+','.join('?' for _ in columns)+')',row)
        originals={str(p):sha(p) for lib in ['one','two'] for p in (native/lib/'upload').glob('*.bmp')};assert len(originals)==133
        # Keep one observer wrapper across cases; clear only its observations.
        events,count=observer(semantic)
        for mode in ['bundled','frozen']:
            case=home/mode;case.mkdir();cfg=dict(config,statePath=str(case/'h.db'))
            for lib in cfg['libraries']:
                with sqlite3.connect(lib['database']) as c:c.execute('UPDATE afiles SET embeds=NULL')
            cat=Catalog(cfg);a=analysis.enqueue(cat,'one',0);b=analysis.enqueue(cat,'two',0,cat.photos({'libraries':'["two"]'}))
            events.clear();count[0]=0
            for _ in range(4):assert analysis._step(cat)
            assert [e['library'] for e in events]==['two','two'] and count[0]==2
            data=dict(root=str(home),home=str(case),config=cfg,mode=mode,jobIds=[a['id'],b['id']],uuids=[a['job_id'],b['job_id']])
            child_spec=case/'input-private.json';write(child_spec,data)
            if mode=='bundled':command=[str(ROOT/'src-tauri/resources/mobile/python/python.exe'),'-I','-B',str(Path(__file__).resolve()),'--child',str(child_spec)]
            else:
                code="import runpy;runpy.run_path("+repr(str(Path(__file__).resolve()))+")['finish']("+repr(str(child_spec))+")"
                command=[str(CURRENT/'librephotos.exe'),'--data-dir',str(case/'d'),'--photos',str(source),'manage','shell','-c',code]
            child_env=dict(env,DJANGO_SETTINGS_MODULE='librephotos.settings.standalone',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
            child_env.pop('PHOTO_FUSION_HOST_CONFIG',None)
            result=subprocess.run(command,cwd=case,env=child_env,capture_output=True,timeout=180);(case/'child.log').write_bytes(result.stdout+result.stderr)
            assert not result.returncode,(mode,result.stderr[-2200:]);value=read(case/'report.json');assert value['passed'];report['cases'].append(value)
            print(json.dumps(dict(passed=True,currentMode=mode,smallLibraryCompleted=True,actualEncodes=4)),flush=True)
        assert all(sha(Path(path))==value for path,value in originals.items());report.update(passed=True,actualEncoderCalls=8,generatedOriginalPaths=133,uniqueGeneratedSources=6,hardlinkAliases=127,originalBytesPreserved=True)
    finally:
        (native/'native.stop').write_text('stop',encoding='utf-8')
        try:process.wait(timeout=45)
        except subprocess.TimeoutExpired:
            subprocess.run(['taskkill','/PID',str(process.pid),'/T','/F'],capture_output=True,check=False);process.wait(timeout=10)
        log.close();write(home/'report.json',report)
    print(json.dumps(dict(passed=True,cases=2,actualEncoderCalls=8)),flush=True)
if __name__=='__main__':main()
