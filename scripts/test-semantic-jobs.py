"""Real SQLite/files/interleavings; inference/renderer are explicit stubs here.

Separate real-native/HTTP acceptance is required before making model claims.
"""
from pathlib import Path
import argparse,hashlib,importlib.util,json,os,sqlite3,struct,subprocess,sys,time,uuid
R=Path(__file__).resolve().parents[1];W=R/'work/integration-phase39'
sys.path.insert(0,str(R/'deployment/librephotos'))
from fusion_catalog import Catalog
import fusion_analysis as analysis
import fusion_semantic as semantic
from fusion_native import NativeUnavailable
spec=importlib.util.spec_from_file_location('fixture',R/'scripts/test-desktop-host.py');fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
checks=[];model='a'*64;hook=None;infer_count=0

def fake_call(config,action,payload=None):
    if action=='status':return dict(vision_key=model)
    assert action=='semantic_preview'
    cat=Catalog(config);p=cat.photos({'libraries':'["one"]'},only_id=payload['file_id'])[0]
    assert hashlib.sha256(Path(p['path']).read_bytes()).hexdigest()==payload['content_sha256']
    output=Path(config['cachePath'])/'native-media'/('preview-'+uuid.uuid4().hex);output.parent.mkdir(parents=True,exist_ok=True);output.write_bytes(Path(p['path']).read_bytes())
    return dict(path=str(output.resolve()))

def fake_image(config,data):
    global infer_count
    infer_count+=1
    if hook:hook()
    return [.25,.5,.75,1.],model

semantic.call=fake_call;semantic.image_analysis=fake_image

def setup():
    work=W/('semantic-state-'+uuid.uuid4().hex[:8]);source=work/'originals';upload=work/'upload';source.mkdir(parents=True);upload.mkdir();db=work/'one.db';fixture.database(db,source,upload)
    with sqlite3.connect(db) as c:
        for row in c.execute('SELECT id,name FROM afiles').fetchall():c.execute('UPDATE afiles SET modified_at=? WHERE id=?',(int((source/row[1]).stat().st_mtime),row[0]))
    c.close()
    cfg=dict(statePath=str((work/'host.db').resolve()),currentLibrary='one',cachePath=str((work/'cache').resolve()),libraries=[dict(id='one',database=str(db.resolve()),uploadPath=str(upload.resolve()))])
    cat=Catalog(cfg);analysis.schema(cat);return cat,cat.photos(),work

def vector(cat,p):
    with cat.db('one') as c:return c.execute('SELECT embeds FROM afiles WHERE id=?',(p['id'],)).fetchone()[0]

def row(cat,job):
    with cat.state() as c:return dict(c.execute('SELECT * FROM analysis_jobs WHERE id=?',(job['id'],)).fetchone())

def plan_values(cat,job):
    with cat.state() as c:
        if c.execute('SELECT 1 FROM analysis_plans WHERE job_id=?',(job['id'],)).fetchone():return [json.loads(r[0]) for r in c.execute('SELECT payload FROM analysis_plan_items WHERE job_id=? ORDER BY position',(job['id'],))]
    return json.loads(row(cat,job)['payload'])

def check(label):checks.append(label);print('PASS',label,flush=True)

def main():
    global model,hook,infer_count
    cat,photos,work=setup();p=photos[0];job=analysis.enqueue(cat,'one',1,[p]);assert analysis._step(cat)
    assert row(cat,job)['state']=='done' and vector(cat,p)==struct.pack('<ffff',.25,.5,.75,1.)
    with cat.state() as c:seen=dict(c.execute('SELECT * FROM analysis_seen').fetchone())
    assert seen['provenance']=='native-original' and seen['source_key'] and seen['vision_key']==model and seen['content_sha256']==hashlib.sha256(Path(p['path']).read_bytes()).hexdigest()
    before=infer_count;analysis._automatic(cat,1);assert len(analysis.rows(cat,{'one'}))==2 # first item only; automatic includes remaining2
    while analysis._step(cat):pass
    jobs=len(analysis.rows(cat,{'one'}));analysis._automatic(cat,1);assert len(analysis.rows(cat,{'one'}))==jobs
    check('New entries use existing afiles vectors and source provenance; ordinary automatic rescans do not re-encode completed photos')
    for scenario in ['cancel','incarnation','hide','exclude','orientation','same-time-content','newer-vector','stale-lease']:
        cat,photos,work=setup();p=photos[0];job=analysis.enqueue(cat,'one',1,[p]);sentinel=b'newer native vector'
        def mutate():
            if scenario=='cancel':analysis.cancel(cat,job['id'],{'one'});return
            if scenario=='same-time-content':
                path=Path(p['path']);stat=path.stat();data=bytearray(path.read_bytes());data[-3]^=1;path.write_bytes(data);os.utime(path,ns=(stat.st_atime_ns,stat.st_mtime_ns));return
            if scenario=='stale-lease':
                with cat.state() as c:c.execute("UPDATE analysis_jobs SET lease='new-owner',state='done',cursor=1 WHERE id=?",(job['id'],))
                return
            with cat.db('one',True) as c:
                if scenario=='incarnation':
                    original=dict(c.execute('SELECT * FROM afiles WHERE id=?',(p['id'],)).fetchone());c.execute('DELETE FROM afiles WHERE id=?',(p['id'],));c.execute('INSERT INTO afiles('+','.join(original)+') VALUES ('+','.join('?' for _ in original)+')',tuple(original.values()))
                elif scenario=='hide':c.execute('INSERT INTO fusion_photo_state(file_id,hidden) VALUES (?,1)',(p['id'],))
                elif scenario=='exclude':c.execute('UPDATE afolders SET is_excluded_from_search=1 WHERE id=?',(p['folder_id'],))
                elif scenario=='orientation':c.execute('UPDATE afiles SET e_orientation=6 WHERE id=?',(p['id'],))
                elif scenario=='newer-vector':c.execute('UPDATE afiles SET embeds=? WHERE id=?',(sentinel,p['id']))
        hook=mutate
        try:analysis._step(cat)
        finally:hook=None
        assert vector(cat,p)==(sentinel if scenario=='newer-vector' else None),scenario
        result=row(cat,job)
        assert result['state']==('cancelled' if scenario=='cancel' else 'done' if scenario=='stale-lease' else 'failed'),result
        if scenario=='stale-lease':assert result['lease']=='new-owner' and result['cursor']==1
        with cat.state() as c:assert not c.execute('SELECT 1 FROM analysis_seen WHERE error IS NULL').fetchone()
        check(scenario+' during inference cannot publish an old vector or overwrite a newer lease/receipt')
    cat,photos,work=setup();p=photos[0];job=analysis.enqueue(cat,'one',1,[p])
    def append_caption():
        with cat.db('one',True) as c:c.execute('UPDATE afiles SET comments=? WHERE id=?',('new caption must survive',p['id']))
        analysis.enqueue(cat,'one',1,[photos[1]],automatic=True)
    hook=append_caption
    try:analysis._step(cat)
    finally:hook=None
    assert row(cat,job)['cursor']==1 and row(cat,job)['state']=='pending' and len(plan_values(cat,job))==2
    assert analysis._step(cat) and row(cat,job)['state']=='done'
    with cat.db('one') as c:assert c.execute('SELECT comments FROM afiles WHERE id=?',(p['id'],)).fetchone()[0]=='new caption must survive'
    check('Upload appended during inference shares the existing receipt, while caption edits survive without needless failure')
    cat,photos,work=setup();job=analysis.enqueue(cat,'one',1,[photos[0]])
    def unavailable():raise NativeUnavailable('temporary engine disconnect')
    hook=unavailable
    try:
        try:analysis._step(cat);raise AssertionError('must be retryable')
        except NativeUnavailable:pass
    finally:hook=None
    assert row(cat,job)['state']=='pending' and row(cat,job)['cursor']==0 and row(cat,job)['lease'] is None
    with cat.state() as c:c.execute('UPDATE analysis_jobs SET updated=0 WHERE id=?',(job['id'],))
    analysis._step(Catalog(cat.config));assert row(cat,job)['state']=='done'
    check('Native engine interruption retains the same job/cursor and resumes with a fresh Catalog')
    cat,photos,work=setup();job=analysis.enqueue(cat,'one',1,[photos[0]]);original_call=semantic.call
    def offline(config,action,payload=None):raise NativeUnavailable('discovery and worker offline')
    semantic.call=offline
    try:
        analysis._automatic(cat,1)
        try:analysis._step(cat);raise AssertionError('worker must record offline error')
        except NativeUnavailable:pass
    finally:semantic.call=original_call
    assert row(cat,job)['cursor']==0 and row(cat,job)['state']=='pending' and row(cat,job)['last_error']
    check('Automatic discovery failure cannot starve pending jobs of their own retryable engine error')
    cat,photos,work=setup();job=analysis.enqueue(cat,'one',1,[photos[0]])
    def legacy():
        with cat.state() as c:
            # Restore the actual old queue shape; new jobs store their plan
            # in indexed entries, so changing only payload is not a legacy job.
            for table in ['analysis_plan_items','analysis_plan_errors','analysis_plans']:c.execute('DELETE FROM '+table+' WHERE job_id=?',(job['id'],))
            c.execute('UPDATE analysis_jobs SET payload=? WHERE id=?',(json.dumps([dict(id=photos[0]['id'],size=photos[0]['size'],mtime=photos[0]['modified_at'])]),job['id']))
    legacy();before=infer_count;analysis._step(cat);assert infer_count==before and row(cat,job)['state']=='failed' and vector(cat,photos[0]) is None
    analysis._automatic(cat,1);assert len(analysis.rows(cat,{'one'}))==2
    check('An unbound pre-upgrade task cannot act on a reused numeric ID; the existing subscription creates a fresh bound plan')
    cat,photos,work=setup();analysis.enqueue(cat,'one',1);while_steps(cat)
    model='b'*64;before=infer_count;analysis._automatic(cat,1);while_steps(cat);assert infer_count==before+3
    with cat.db('one',True) as c:c.execute('UPDATE afiles SET embeds=NULL WHERE id=?',(photos[0]['id'],))
    before=infer_count;analysis._automatic(cat,1);while_steps(cat);assert infer_count==before+1
    check('Changed loaded image-model provenance and missing native vectors are automatically repaired through the same queue')
    cat,photos,work=setup();p=photos[0];legacy_blob=struct.pack('<ffff',.1,.2,.3,.4)
    with cat.db('one',True) as c:c.execute('UPDATE afiles SET embeds=? WHERE id=?',(legacy_blob,p['id']))
    with cat.state() as c:c.execute('INSERT INTO analysis_seen(library,file_id,size,mtime,error) VALUES (?,?,?,?,NULL)',('one',p['id'],p['size'],p['modified_at']))
    cat.setting('native_analysis_enabled',{'one':True});analysis._automatic(cat,1);assert vector(cat,p)==legacy_blob
    with cat.state() as c:assert c.execute('SELECT provenance FROM analysis_seen WHERE file_id=?',(p['id'],)).fetchone()[0]=='legacy-retained'
    before=infer_count;analysis.enqueue(cat,'one',1,[cat.photos(only_id=p['id'])[0]]);while_steps(cat);assert vector(cat,p)==legacy_blob and infer_count==before+2 # existing automatic plan has the other2
    check('Upgrade retains legacy native vector bytes and labels their provenance without claiming fresh inference')
    cat,photos,work=setup();p=photos[0];job=analysis.enqueue(cat,'one',1,[p]);cfg=work/'config.json';cfg.write_text(json.dumps(cat.config))
    result=subprocess.run([sys.executable,str(Path(__file__).resolve()),'--child',str(cfg)],capture_output=True,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    assert result.returncode==73 and row(cat,job)['state']=='running' and vector(cat,p) is None
    with cat.state() as c:c.execute('UPDATE analysis_jobs SET updated=0 WHERE id=?',(job['id'],))
    analysis._step(Catalog(cat.config));assert row(cat,job)['state']=='done' and row(cat,job)['cursor']==1
    check('Actual worker process exit leaves a reclaimable lease; restart resumes the same durable job once')
    cat,photos,work=setup();job=analysis.enqueue(cat,'one',1,[photos[0]])
    def wait_heartbeat():
        with cat.state() as c:c.execute('UPDATE analysis_jobs SET updated=0 WHERE id=?',(job['id'],))
        deadline=time.monotonic()+13
        while row(cat,job)['updated']==0 and time.monotonic()<deadline:time.sleep(.2)
        assert row(cat,job)['updated']>0 and analysis._step(Catalog(cat.config)) is False
    hook=wait_heartbeat
    try:analysis._step(cat)
    finally:hook=None
    assert row(cat,job)['state']=='done'
    check('A real heartbeat renews the owned lease during slow inference and prevents another worker reclaiming it')
    report=dict(passed=True,checks=checks,actualChildExits=1,actualSqliteAndFilesystem=True,stubInferenceAndPreview=True,realNativeModel=False,nativeGui=False,physicalPhone=False,personalWrites=False)
    (W/'semantic-state-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8');print('COMPLETE',len(checks),'semantic state checks',flush=True)

def while_steps(cat):
    for _ in range(15):
        if not analysis._step(cat):return
    raise AssertionError('queue did not drain')

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--child',type=Path);args=parser.parse_args()
    if args.child:
        hook=lambda:os._exit(73)
        analysis._step(Catalog(json.loads(args.child.read_text())))
        raise AssertionError('child did not exit')
    main()
