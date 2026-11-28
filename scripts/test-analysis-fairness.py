"""Real SQLite scheduling, source preparation, restart and lease checks.

Only generated catalogs/originals are used. The large fixture has 100000 photo
metadata rows, 136 physical generated originals and 100000 completed tasks.
No inference, natural relevance, physical phone or native GUI claim.
"""
from pathlib import Path
import argparse,contextlib,hashlib,importlib.util,json,os,sqlite3,stat,subprocess,sys,threading,time,tracemalloc,uuid
ROOT=Path(__file__).resolve().parents[1]

def owned(path):
    path=Path(path).absolute();boundary=(ROOT/'work').resolve()
    if path==boundary or not path.is_relative_to(boundary):raise ValueError('Generated paths must be within project work')
    for parent in (path,*path.parents):
        if parent==boundary:break
        try:value=parent.lstat()
        except FileNotFoundError:continue
        if stat.S_ISLNK(value.st_mode) or getattr(value,'st_file_attributes',0)&0x400:raise ValueError('Generated paths must not traverse links')
    return path

def runtime(path):
    path=Path(path).resolve()
    if path not in [(ROOT/'deployment/librephotos').resolve(),(ROOT/'src-tauri/resources/librephotos').resolve()]:raise ValueError('Use a declared current runtime')
    sys.path.insert(0,str(path))
    from fusion_catalog import Catalog
    import fusion_analysis as analysis
    import fusion_analysis_plan as plans
    import fusion_semantic as semantic
    for module in [analysis,plans,semantic]:
        if Path(module.__file__).resolve().parent!=path:raise ValueError('Mixed runtime modules')
    return Catalog,analysis,plans,semantic

def sha(path):
    with path.open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()

def step_once(spec_path):
    spec_path=owned(spec_path);data=json.loads(spec_path.read_text(encoding='utf-8'))
    cfg=data['config']
    for value in [cfg['statePath'],cfg['cachePath'],*(p[k] for p in cfg['libraries'] for k in ['database','uploadPath'])]:owned(value)
    Catalog,analysis,plans,semantic=runtime(data['runtime'])
    cat=Catalog(cfg);assert analysis._step(cat)
    with cat.state() as c:heads=[plans.head(c,j) for j in data['jobs']]
    result=dict(python=sys.version,sqlite=sqlite3.sqlite_version,heads=[dict(id=h['id'],library=h['library'],prepared=h['plan_count'],ready=h['plan_ready']) for h in heads],
                sourceHashes={n:sha(Path(data['runtime'])/n) for n in ['fusion_semantic.py','fusion_analysis_plan.sql']})
    print('FAIRNESS_STEP='+json.dumps(result),flush=True)
    return result

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work',type=Path,default=ROOT/'work/h65f')
    parser.add_argument('--step',type=Path)
    args=parser.parse_args()
    if args.step:step_once(args.step);return
    work=owned(args.work)
    if work.exists():raise ValueError('Use a fresh generated test root')
    work.mkdir()
    Catalog,analysis,plans,semantic=runtime(ROOT/'deployment/librephotos')
    loader=importlib.util.spec_from_file_location('fixture',ROOT/'scripts/test-desktop-host.py')
    fixture=importlib.util.module_from_spec(loader);loader.loader.exec_module(fixture)
    checks=[];metrics={};children=[]
    def setup(photo_rows=130,history_rows=0):
        home=work/uuid.uuid4().hex[:8];home.mkdir();libraries=[]
        for lib,total in [('one',photo_rows),('two',3),('three',3)]:
            directory=home/lib;directory.mkdir();source=directory/'p';source.mkdir();upload=directory/'u';upload.mkdir()
            db=directory/'c.db';fixture.database(db,source,upload)
            with sqlite3.connect(db) as c:
                for identifier,name in c.execute('SELECT id,name FROM afiles').fetchall():c.execute('UPDATE afiles SET modified_at=? WHERE id=?',(int((source/name).stat().st_mtime),identifier))
                query=c.execute('SELECT * FROM afiles WHERE id=1');columns=[x[0] for x in query.description];values=list(query.fetchone())
                def added():
                    for identifier in range(4,total+1):
                        name='bulk-'+str(identifier)+'.jpg';row=list(values)
                        if identifier<=130:os.link(source/'fixture-0.jpg',source/name)
                        row[columns.index('id')]=identifier;row[columns.index('name')]=name
                        yield row
                c.executemany('INSERT INTO afiles('+','.join(columns)+') VALUES ('+','.join('?' for _ in columns)+')',added())
            libraries.append(dict(id=lib,name=lib,database=str(db),uploadPath=str(upload)))
        cfg=dict(enabled=False,statePath=str(home/'host.db'),currentLibrary='one',cachePath=str(home/'cache'),libraries=libraries)
        cat=Catalog(cfg);analysis.schema(cat)
        if history_rows:
            with cat.state() as c:
                c.executemany("INSERT INTO analysis_jobs(job_id,library,user_id,state,created,updated,finished,cursor,payload,errors,kind) VALUES (?,'one',1,'done',1,1,1,0,'[]','[]','semantic')",
                              ((f'{n:08x}-1111-4111-8111-{n:012x}',) for n in range(history_rows)))
        jobs=[analysis.enqueue(cat,lib,1) for lib in ['one','two','three']]
        originals={str(p):sha(p) for lib in libraries for p in Path(lib['database']).parent.joinpath('p').glob('*.jpg')}
        return home,cat,jobs,originals
    def heads(cat,jobs):
        with cat.state() as c:return [plans.head(c,j['id']) for j in jobs]
    def preserve(cat,originals):
        assert all(sha(Path(p))==value for p,value in originals.items())
        for lib in cat.config['libraries']:
            with cat.db(lib['id']) as c:assert c.execute('SELECT COUNT(*) FROM afiles WHERE embeds IS NOT NULL').fetchone()[0]==0
    def history_hash(cat,maximum):
        value=hashlib.sha256()
        with cat.state() as c:
            for row in c.execute('SELECT * FROM analysis_jobs WHERE id<=? ORDER BY id',(maximum,)):value.update(json.dumps(tuple(row),separators=(',',':')).encode())
        return value.hexdigest()
    home,cat,jobs,originals=setup(100000,100000)
    before=history_hash(cat,100000)
    with cat.state() as c:c.execute('DROP INDEX analysis_semantic_active_id')
    analysis.schema(cat)
    assert history_hash(cat,100000)==before
    checks.append('Active-index migration retains all 100000 completed task rows byte-for-byte')
    original_state=cat.state;ticks=[0];queries=[]
    @contextlib.contextmanager
    def measured_state():
        with original_state() as c:
            def progress():ticks[0]+=1;return 0
            c.set_progress_handler(progress,100);c.set_trace_callback(queries.append);yield c
    cat.state=measured_state
    start=time.perf_counter();tracemalloc.start()
    for _ in range(3):assert analysis._step(cat)
    _,peak=tracemalloc.get_traced_memory();tracemalloc.stop();three_turn_seconds=time.perf_counter()-start
    current=heads(cat,jobs)
    assert [h['plan_count'] for h in current]==[64,3,3],current
    assert [h['job_id'] for h in current]==[j['job_id'] for j in jobs]
    assert peak<8*1024*1024,peak
    analysis.cancel(cat,jobs[1]['id'],{'two'},include_errors=False)
    analysis.cancel(cat,jobs[2]['id'],{'three'},include_errors=False)
    assert analysis._step(cat) and heads(cat,jobs)[0]['plan_count']==128
    assert ticks[0]<1000,ticks
    cat.state=original_state
    statements=list(dict.fromkeys(q for q in queries if q.startswith("SELECT id FROM analysis_jobs WHERE kind='semantic'")))
    with cat.state() as c:query_plans=[dict(sql=q,plan=[r[3] for r in c.execute('EXPLAIN QUERY PLAN '+q)]) for q in statements]
    assert query_plans and all(any('analysis_semantic_active_id' in r for r in p['plan']) for p in query_plans),query_plans
    assert history_hash(cat,100000)==before
    preserve(cat,originals)
    metrics.update(photoMetadataRows=100000,completedTasks=100000,physicalOriginals=len(originals),prepareTurns=4,
                   sourcePreparationBatch=64,pythonPeakBytes=peak,threePreparationTurnsSeconds=three_turn_seconds,
                   stateVmStepsUpperBound=ticks[0]*100,queryPlans=query_plans)
    checks.append('Three libraries receive bounded preparation turns; wrap and cancellation preserve IDs and do not scan terminal history')
    bundled=ROOT/'src-tauri/resources/mobile/python/python.exe'
    loader=importlib.util.spec_from_file_location('cross',ROOT/'scripts/test-cross-volume-acceptance.py')
    cross=importlib.util.module_from_spec(loader);sys.path.insert(0,str(ROOT/'scripts'));loader.loader.exec_module(cross)
    for mode in ['bundled','frozen']:
        home,cat,jobs,originals=setup();assert analysis._step(cat)
        adapter=ROOT/'deployment/librephotos' if mode=='bundled' else ROOT/'src-tauri/resources/librephotos'
        data=dict(config=cat.config,runtime=str(adapter),jobs=[j['id'] for j in jobs])
        spec_path=home/'input.json';spec_path.write_text(json.dumps(data),encoding='utf-8')
        env=cross.isolated_environment(home/'profile',bundled)
        if mode=='bundled':
            command=[str(bundled),'-B',str(Path(__file__).resolve()),'--step',str(spec_path)]
        else:
            env.update(DJANGO_SETTINGS_MODULE='librephotos.settings.standalone',FUSION_FAIRNESS_INPUT=str(spec_path),
                       FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',
                       FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
            code="import runpy,os;runpy.run_path("+repr(str(Path(__file__).resolve()))+")['step_once'](os.environ['FUSION_FAIRNESS_INPUT'])"
            command=[str(ROOT/'src-tauri/resources/librephotos/librephotos.exe'),'--data-dir',str(home/'service-data'),'--photos',str(home/'one/p'),'manage','shell','-c',code]
        p=subprocess.run(command,cwd=home,env=env,capture_output=True,timeout=90)
        (home/(mode+'.log')).write_bytes(p.stdout+p.stderr)
        assert not p.returncode,p.stderr[-1800:]
        value=json.loads(next(line.split('=',1)[1] for line in p.stdout.decode('utf-8').splitlines() if line.startswith('FAIRNESS_STEP=')))
        assert value['python'].startswith('3.13' if mode=='bundled' else '3.11')
        assert [h['prepared'] for h in value['heads']]==[64,3,0]
        for name,digest in value['sourceHashes'].items():assert digest==sha(ROOT/'deployment/librephotos'/name)
        preserve(cat,originals);children.append(dict(mode=mode,**value))
    checks.append('Fresh bundled 3.13 and actual frozen 3.11 processes continue the persisted next-library turn')
    home,cat,jobs,originals=setup();barrier=threading.Barrier(3);errors=[]
    def worker():
        try:barrier.wait(timeout=10);assert analysis._step(cat)
        except BaseException as error:errors.append(repr(error))
    threads=[threading.Thread(target=worker) for _ in range(2)]
    for thread in threads:thread.start()
    barrier.wait(timeout=10)
    for thread in threads:thread.join(45);assert not thread.is_alive()
    assert not errors,errors
    assert [h['plan_count'] for h in heads(cat,jobs)]==[64,3,0]
    preserve(cat,originals)
    checks.append('Concurrent SQLite claimants advance different tasks without duplicate plan publication')
    home,cat,jobs,originals=setup()
    with cat.state() as c:
        c.execute("UPDATE analysis_jobs SET state='running',lease='old-lease',updated=? WHERE id=?",(int(time.time()),jobs[0]['id']))
        c.execute('UPDATE analysis_jobs SET updated=? WHERE id=?',(int(time.time())+300,jobs[1]['id']))
        old=plans.head(c,jobs[0]['id']);future=plans.head(c,jobs[1]['id'])
    assert analysis._step(cat)
    current=heads(cat,jobs);assert current[0]==old and current[1]==future and current[2]['plan_count']==3
    with cat.state() as c:c.execute('UPDATE analysis_jobs SET updated=0 WHERE id=?',(jobs[0]['id'],))
    assert analysis._step(cat);before=heads(cat,jobs)[0]
    semantic._finish(cat,old,'old-lease',None,None)
    assert heads(cat,jobs)[0]==before and before['plan_count']==64
    preserve(cat,originals)
    checks.append('Healthy running leases and future retries are skipped; expired reclaim rejects a stale completion')
    for raw in ['true','-1',str(2**63),'"bad"','{broken',str(2**63-1)]:
        home,cat,jobs,originals=setup()
        with cat.state() as c:c.execute('INSERT OR REPLACE INTO settings VALUES(?,?)',(semantic.SCHEDULER_KEY,raw))
        assert analysis._step(cat) and [h['plan_count'] for h in heads(cat,jobs)]==[64,0,0]
        preserve(cat,originals)
    checks.append('Invalid/corrupt and deleted-high-ID scheduler cursors safely fall back or wrap')
    home,cat,jobs,originals=setup()
    with cat.state() as c:
        c.execute('DELETE FROM analysis_plans WHERE job_id=?',(jobs[0]['id'],))
        c.execute("UPDATE analysis_jobs SET payload='{broken' WHERE id=?",(jobs[0]['id'],))
    assert analysis._step(cat) and analysis._step(cat)
    current=heads(cat,jobs)
    assert current[0]['state']=='failed' and current[1]['plan_count']==3 and current[0]['job_id']==jobs[0]['job_id']
    with cat.state() as c:assert c.execute('SELECT payload FROM analysis_jobs WHERE id=?',(jobs[0]['id'],)).fetchone()[0]=='{broken'
    preserve(cat,originals)
    checks.append('Malformed legacy work fails visibly, retains its raw payload and yields the next turn')
    report=dict(passed=True,checks=checks,metrics=metrics,childRuntimeChecks=children,generatedOnly=True,
                inferenceNotInvoked=True,nativeGui=False,physicalPhone=False,scope=__doc__,
                sourceHashes={n:sha(ROOT/'deployment/librephotos'/n) for n in ['fusion_semantic.py','fusion_analysis_plan.sql']})
    (work/'report.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(dict(passed=True,checks=len(checks),metrics=metrics)),flush=True)
if __name__=='__main__':main()
