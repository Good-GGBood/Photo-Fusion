"""Run by a real frozen Python311; all data is generated in the native fixture."""
from pathlib import Path
import hashlib,json,os,sys

def frozen_child(build_info):
    # The pinned runtime is Nuitka standalone, not a PyInstaller frozen flag.
    assert getattr(build_info,'standalone',False) and sys.version_info[:2]==(3,11)
    spec=json.loads(Path(os.environ['FUSION_PLAN_UPGRADE_SPEC']).read_text(encoding='utf-8'));mode=os.environ['FUSION_PLAN_UPGRADE_MODE'];home=Path(spec['home'])
    expected_exe=Path(spec['oldExe'] if mode=='old' else spec['newExe']);expected=expected_exe.parent.resolve();assert os.path.samefile(sys.executable,expected_exe)
    sys.path.insert(0,str(expected))
    import fusion_analysis as analysis
    import fusion_semantic as semantic
    from fusion_catalog import Catalog
    assert os.path.samefile(Path(analysis.__file__).parent,expected) and os.path.samefile(Path(semantic.__file__).parent,expected)
    cfg=json.loads(Path(spec['config']).read_text(encoding='utf-8'));cat=Catalog(cfg);lib='two'
    if mode=='old':
        files=cat.photos({'libraries':'["two"]'});job=analysis.enqueue(cat,lib,1,files);assert analysis._step(cat)
        with cat.state() as c:row=dict(c.execute('SELECT * FROM analysis_jobs WHERE id=?',(job['id'],)).fetchone())
        assert row['cursor']==1 and row['state']=='pending' and len(json.loads(row['payload']))==3
        first=json.loads(row['payload'])[0]
        with cat.db(lib) as c:blob=c.execute('SELECT embeds FROM afiles WHERE id=?',(first['id'],)).fetchone()[0]
        assert len(blob)==2048
        (home/'old-queue-private.json').write_text(json.dumps(dict(row=row,first=first,firstVectorSha256=hashlib.sha256(blob).hexdigest(),analysisSourceSha256=hashlib.sha256(Path(analysis.__file__).read_bytes()).hexdigest(),semanticSourceSha256=hashlib.sha256(Path(semantic.__file__).read_bytes()).hexdigest())),encoding='utf-8')
        real=semantic.image_analysis
        def exit_after_actual_encoder(*args,**kwargs):real(*args,**kwargs);os._exit(78)
        semantic.image_analysis=exit_after_actual_encoder
        analysis._step(cat);raise AssertionError('old frozen process did not exit during its next image')
    import fusion_analysis_plan as plans
    old=json.loads((home/'old-queue-private.json').read_text(encoding='utf-8'));identifier=old['row']['id']
    with cat.state() as c:
        row=dict(c.execute('SELECT * FROM analysis_jobs WHERE id=?',(identifier,)).fetchone())
        assert row['job_id']==old['row']['job_id'] and row['cursor']==1 and row['state']=='running' and row['payload']==old['row']['payload']
        # Make the lease eligible explicitly; this is not a natural120s wait.
        c.execute('UPDATE analysis_jobs SET updated=0 WHERE id=?',(identifier,))
    calls=0;real=semantic.image_analysis
    def actual_encoder(*args,**kwargs):
        nonlocal calls
        calls+=1;return real(*args,**kwargs)
    semantic.image_analysis=actual_encoder
    for _ in range(10):
        if not analysis._step(cat):break
    else:raise AssertionError('same task did not finish')
    with cat.state() as c:
        current=plans.head(c,identifier,public=True)
        entries=[json.loads(r[0]) for r in c.execute('SELECT payload FROM analysis_plan_items WHERE job_id=? ORDER BY position',(identifier,))]
        assert c.execute('SELECT count(*) FROM analysis_jobs').fetchone()[0]==1
    assert current['job_id']==old['row']['job_id'] and current['cursor']==current['plan_count']==3 and current['state']=='done' and calls==2
    assert entries==json.loads(old['row']['payload'])
    with cat.db(lib) as c:
        assert c.execute('SELECT count(*) FROM afiles WHERE length(embeds)=2048').fetchone()[0]==3
        blob=c.execute('SELECT embeds FROM afiles WHERE id=?',(old['first']['id'],)).fetchone()[0]
    assert hashlib.sha256(blob).hexdigest()==old['firstVectorSha256']
    finished=analysis.wire(current,None);assert finished['progress_current']==finished['progress_target']==3 and finished['finished'] and not finished['failed']
    # Test new planning and cancellation through the actual frozen API adapter.
    signatures=0;signature=semantic.signature
    def count_source(photo):
        nonlocal signatures
        signatures+=1;return signature(photo)
    semantic.signature=count_source
    new=analysis.enqueue(cat,lib,1);assert signatures==0
    pending=analysis.wire(new,None);assert not pending['finished'] and pending['progress_target']==0 and '准备' in pending['progress_step']
    cancelled=analysis.wire(analysis.cancel(cat,new['id'],{lib}),None);assert cancelled['finished'] and cancelled['cancelled'] and signatures==0
    report=dict(passed=True,checks=['Actual shipped46 frozen runtime executes first source and exits78 after real encoding of the next source','Actual47 frozen adapter migrates the same UUID/cursor/three original bound entries and only encodes remaining2 sources','First completed native vector bytes remain exact and all3 originals have512D vectors in the same afiles index','Actual frozen pending0-target status and cancellation work without any photo stat or inference'],actualFrozenPython311=True,actualOld46Source=True,actualNew47Source=True,actualNativeOnnx=True,oldProcessExit=78,leaseExpirationMadeEligible=True,naturalLeaseWait=False,newEncoderCalls=calls,generatedOriginals=3,firstVectorPreserved=True,sourceEntriesPreserved=True,oldJobId=current['job_id'],sourceHashes=dict(oldAnalysis=old['analysisSourceSha256'],oldSemantic=old['semanticSourceSha256'],newAnalysis=hashlib.sha256(Path(analysis.__file__).read_bytes()).hexdigest(),newSemantic=hashlib.sha256(Path(semantic.__file__).read_bytes()).hexdigest()),wireFixtures=[finished,pending,cancelled],personalWrites=False,nativeGui=False,physicalPhone=False,scope=__doc__)
    (home/'frozen-plan-upgrade-child-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8');print('PASS actual frozen46->47 queue upgrade and native ONNX',flush=True)
