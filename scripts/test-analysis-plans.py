"""Real SQLite/files/legacy records and process exits; inference is stubbed.

The frozen46->47/native-ONNX upgrade and authenticated HTTP are separate gates.
"""
from pathlib import Path
import argparse,hashlib,importlib.util,json,os,sqlite3,subprocess,sys,time,uuid,zipfile
R=Path(__file__).resolve().parents[1];W=R/'work/integration-phase39'
spec=importlib.util.spec_from_file_location('semanticfixture',R/'scripts/test-semantic-jobs.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);m.W=W
analysis=m.analysis;semantic=m.semantic
import fusion_analysis_plan as plans
checks=[]

def passed(text):checks.append(text);print('PASS',text,flush=True)

def expand(cat,work,total=130):
    with cat.db('one',True) as c:
        source=c.execute('SELECT * FROM afiles ORDER BY id LIMIT 1').fetchone();columns=[k for k in source.keys() if k!='id'];values=[source[k] for k in columns]
        for n in range(total-3):
            name='Bulk-'+str(n)+'.jpg';os.link(work/'originals'/source['name'],work/'originals'/name);row=list(values);row[columns.index('name')]=name
            c.execute('INSERT INTO afiles('+','.join(columns)+') VALUES ('+','.join('?' for _ in columns)+')',row)

def drain(cat):
    for _ in range(500):
        if not analysis._step(cat):return
    raise AssertionError('same queue did not drain')

def header(cat,job):
    with cat.state() as c:return plans.head(c,job['id'],public=True)

def prepare(cat,job):
    while semantic.planning(cat,job['id']):assert analysis._step(cat)

def legacy(cat,photos,*,state='pending',cursor=0,errors=None,payload=None):
    payload=json.dumps([semantic.item(p) for p in photos]) if payload is None else payload;errors=json.dumps(errors or [])
    with cat.state() as c:
        id=c.execute("INSERT INTO analysis_jobs(job_id,library,user_id,state,created,updated,cursor,payload,errors,cancel) VALUES (?,'one',1,?,10,0,?,?,?,?)",(str(uuid.uuid4()),state,cursor,payload,errors,int(state=='cancelled'))).lastrowid
        return dict(c.execute('SELECT * FROM analysis_jobs WHERE id=?',(id,)).fetchone())

def child(config,mode):
    cat=m.Catalog(json.loads(config.read_text(encoding='utf-8')))
    if mode=='before-commit':
        original=plans.append
        def exit_inside(c,*args,**kwargs):original(c,*args,**kwargs);os._exit(84)
        plans.append=exit_inside
    else:
        original=semantic._prepare
        def exit_after(*args,**kwargs):original(*args,**kwargs);os._exit(85)
        semantic._prepare=exit_after
    analysis._step(cat);raise AssertionError('child did not exit')

def main():
    cat,photos,work=m.setup();expand(cat,work);count=0;signature=semantic.signature
    def source(p):
        nonlocal count
        count+=1;return signature(p)
    semantic.signature=source
    try:
        job=analysis.enqueue(cat,'one',1);assert count==0 and header(cat,job)['plan_count']==0
        seen=0;maximum=0
        while semantic.planning(cat,job['id']):
            before=count;analysis._step(cat);maximum=max(maximum,count-before);current=header(cat,job)
            assert current['id']==job['id'] and current['plan_count']>=seen and current['cursor']==0;seen=current['plan_count']
        assert seen==130 and maximum<=64 and len(m.plan_values(cat,job))==130
        assert m.row(cat,job)['payload']=='[]' and len(analysis.rows(cat,{'one'}))==1
    finally:semantic.signature=signature
    passed('Whole-library request performs no photo stat; bounded64-entry preparation retains one task and all130 identities')

    # Upload after the high-water snapshot is appended to the SAME task once.
    cat,photos,work=m.setup();job=analysis.enqueue(cat,'one',1);expand(cat,work,total=4);new=cat.photos(only_id=4)[0]
    upload=analysis.enqueue(cat,'one',1,[new],automatic=True);assert upload['job_id']==job['job_id']
    prepare(cat,job);values=m.plan_values(cat,job);assert {p['id'] for p in values}=={1,2,3,4} and len(values)==4
    assert analysis.enqueue(cat,'one',1,[new],automatic=True)['id']==job['id'] and header(cat,job)['plan_count']==4
    drain(cat);assert header(cat,job)['state']=='done' and header(cat,job)['cursor']==4
    passed('Upload during preparation and repeated append share one UUID and do not duplicate source entries')

    cat,photos,work=m.setup();expand(cat,work);job=analysis.enqueue(cat,'one',1);original=semantic.signature;called=False
    def cancel_during(p):
        nonlocal called
        if not called:called=True;analysis.cancel(cat,job['id'],{'one'})
        return original(p)
    semantic.signature=cancel_during
    try:analysis._step(cat)
    finally:semantic.signature=original
    current=header(cat,job);assert called and current['state']=='cancelled' and current['plan_count']==current['cursor']==0
    assert not cat.setting('native_analysis_enabled')['one'] and not analysis._step(cat)
    passed('Cancel during real source preparation remains responsive and prevents the old lease publishing any staged entries')

    cat,photos,work=m.setup();job=analysis.enqueue(cat,'one',1)
    with cat.db('one',True) as c:c.execute("UPDATE fusion_discovery_policy SET generation=?",('f'*32,))
    analysis._step(cat);assert header(cat,job)['state']=='failed' and header(cat,job)['plan_count']==0
    assert all(m.vector(cat,p) is None for p in photos)
    passed('A changed catalog generation stops the bound manual plan without touching another catalog or any vector')

    cat,photos,work=m.setup();job=analysis.enqueue(cat,'one',1);library=Path(cat.config['libraries'][0]['database']);offline=library.with_suffix('.offline')
    # Exact generated file rename; never a user photo or recursive move.
    library.rename(offline)
    try:
        try:analysis._step(cat);raise AssertionError('offline source must be retryable')
        except semantic.NativeUnavailable:pass
        assert header(cat,job)['state']=='pending' and header(cat,job)['last_error']
    finally:offline.rename(library)
    with cat.state() as c:c.execute('UPDATE analysis_jobs SET updated=0 WHERE id=?',(job['id'],))
    drain(cat);assert header(cat,job)['state']=='done' and header(cat,job)['job_id']==job['job_id']
    passed('An offline generated catalog retains the same pending plan and resumes after restoring the exact file')

    # Actual shipped46 payload source, cursor and errors are retained atomically.
    cat,photos,work=m.setup();old_error=dict(file_id=photos[0]['id'],source_key=semantic.item(photos[0])['source_key'],message='Retained46 failure')
    job=legacy(cat,photos,cursor=1,errors=[old_error]);old_plan=json.loads(job['payload']);before=m.infer_count
    with cat.db('one',True) as c:c.execute("UPDATE afiles SET comments='New caption survives old plan' WHERE id=?",(photos[1]['id'],))
    drain(cat);current=header(cat,job);wire=analysis.wire(current,None)
    assert current['job_id']==job['job_id'] and current['cursor']==3 and current['state']=='failed' and m.infer_count-before==2
    assert m.plan_values(cat,job)==old_plan and json.loads(current['errors'])==[old_error]
    assert wire['progress_target']==wire['progress_current']==3 and wire['result']['errors']==[old_error]
    with cat.db('one') as c:assert c.execute('SELECT comments FROM afiles WHERE id=?',(photos[1]['id'],)).fetchone()[0]=='New caption survives old plan'
    passed('Legacy JSON transfers once with exact item values/order, UUID/cursor/error history; only remaining2 items execute and captions survive')

    cat,photos,work=m.setup();historical=[legacy(cat,photos,state=state,cursor=3) for state in ['done','cancelled']]
    analysis.schema(cat);analysis.rows(cat,{'one'});analysis._step(cat)
    for job in historical:
        found=m.row(cat,job)
        assert {k:found[k] for k in job}==job
        with cat.state() as c:assert not c.execute('SELECT 1 FROM analysis_plans WHERE job_id=?',(job['id'],)).fetchone()
    passed('Completed/cancelled legacy task fields and payload bytes remain untouched; status reads do not migrate their history')

    cat,photos,work=m.setup();bad=[legacy(cat,photos,payload='broken-json'),legacy(cat,photos,payload='[1]'),legacy(cat,photos,cursor=4)]
    for _ in bad:assert analysis._step(cat)
    for job in bad:
        current=header(cat,job);assert current['state']=='failed' and current['last_error'] and m.row(cat,job)['payload']==job['payload']
        assert analysis.wire(current,None)['failed']
    job=analysis.enqueue(cat,'one',1,[photos[0]]);drain(cat);assert header(cat,job)['state']=='done'
    passed('Malformed legacy payload, non-object entry and invalid cursor stop visibly with originals retained; later valid work is not starved')

    cat,photos,work=m.setup();job=analysis.enqueue(cat,'one',1,photos);image=semantic.image_analysis
    def bad_image(*args):raise ValueError('Generated decode failure')
    semantic.image_analysis=bad_image
    try:drain(cat)
    finally:semantic.image_analysis=image
    current=header(cat,job);assert current['state']=='failed' and current['plan_errors']==3 and m.row(cat,job)['errors']=='[]'
    count=len(analysis.rows(cat,{'one'}));analysis._automatic(cat,1);assert len(analysis.rows(cat,{'one'}))==count
    assert len(json.loads(header(cat,job)['errors']))==3
    passed('Per-entry error rows preserve all diagnostics and the existing60-second source retry backoff without growing the job JSON')

    for mode,exit_code in [('before-commit',84),('after-commit',85)]:
        cat,photos,work=m.setup();expand(cat,work);job=analysis.enqueue(cat,'one',1);config=work/'plan-config.json';config.write_text(json.dumps(cat.config),encoding='utf-8')
        p=subprocess.run([sys.executable,str(Path(__file__).resolve()),'--child',str(config),'--mode',mode],capture_output=True,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0));assert p.returncode==exit_code,p.stderr[-2000:]
        current=header(cat,job);assert current['plan_count']==(0 if mode=='before-commit' else 64)
        with cat.state() as c:c.execute('UPDATE analysis_jobs SET updated=0 WHERE id=?',(job['id'],))
        drain(cat);current=header(cat,job);assert current['state']=='done' and current['cursor']==current['plan_count']==130
        assert current['job_id']==job['job_id'] and len(m.plan_values(cat,job))==130
        passed('Actual child exit '+str(exit_code)+' '+mode+' resumes the same130-entry task without omissions or duplicate publication')
    report=dict(passed=True,checks=checks,actualSQLiteAndFilesystem=True,actualChildExits=[84,85],inferenceAndRendererStubbed=True,nativeGui=False,physicalPhone=False,personalWrites=False,scope=__doc__)
    (W/'analysis-plan-state-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8');print('COMPLETE',len(checks),'analysis plan checks',flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--child',type=Path);parser.add_argument('--mode');args=parser.parse_args()
    child(args.child,args.mode) if args.child else main()
