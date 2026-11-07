"""Real SQLite/process interleavings for shared scene jobs; native RPC is injected.

Generated catalogs only. Actual native-model/HTTP acceptance is a separate gate.
"""
from pathlib import Path
import contextlib,importlib.util,json,os,sqlite3,subprocess,sys,time,unittest,uuid
from unittest.mock import patch
R=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('scene_fixture',R/'scripts/test-scenes.py')
fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
scenes=fixture.scenes;analysis=fixture.analysis;Catalog=fixture.Catalog
W=R/'work/integration-phase42';W.mkdir(parents=True,exist_ok=True)

def file_barrier(directory,prefix,count,identity):
    directory=Path(directory);(directory/(prefix+'-'+identity)).write_text('ready',encoding='utf-8')
    deadline=time.monotonic()+25
    while len(list(directory.glob(prefix+'-*')))<count:
        if time.monotonic()>deadline:raise TimeoutError('Generated worker barrier '+prefix)
        time.sleep(.02)

def child_enqueue(config,library,automatic,directory,count,identity,output):
    try:
        cat=Catalog(config);scenes.schema(cat)
        original=cat.setting
        def setting(key,value=None):
            result=original(key,value)
            if key=='native_scenes_enabled' and value is None and not automatic:
                file_barrier(directory,'old-read',count,identity)
            return result
        cat.setting=setting
        file_barrier(directory,'start',count,identity)
        with patch.object(scenes,'manifest',return_value={library:'b'*64}):
            scenes.enqueue(cat,library,1,automatic=automatic)
        Path(output).write_text(json.dumps({'passed':True}),encoding='utf-8')
    except BaseException as error:
        Path(output).write_text(json.dumps({'passed':False,'error':repr(error)}),encoding='utf-8')
        raise

class ConcurrentScenes(unittest.TestCase):
    setUp=fixture.Scenes.setUp
    bridge=fixture.Scenes.bridge
    job=fixture.Scenes.job
    run_job=fixture.Scenes.run_job
    cache=fixture.Scenes.cache

    def count(self):
        with self.cat.state() as c:return c.execute("SELECT count(*) FROM analysis_jobs WHERE kind='scenes'").fetchone()[0]

    def interleave(self,action):
        original=scenes.enqueue
        def intercepted(*args,**kwargs):
            action()
            return original(*args,**kwargs)
        with patch.object(scenes,'enqueue',side_effect=intercepted),patch.object(scenes,'call',side_effect=self.bridge):
            scenes.automatic(self.cat,1)

    def test_completion_after_discovery_does_not_enqueue_a_second_job(self):
        self.run_job();self.stamp='b'*64;self.job()
        self.interleave(lambda:self.assertTrue(scenes.step(self.cat)))
        self.assertEqual(self.count(),2)
        with self.cat.state() as c:self.assertEqual(c.execute("SELECT count(*) FROM analysis_jobs WHERE state='pending'").fetchone()[0],0)
        self.assertEqual(self.cache()[0],self.stamp)

    def test_cancel_after_discovery_cannot_reenable_automatic_scenes(self):
        self.run_job();self.stamp='b'*64;identifier=self.job()
        self.interleave(lambda:analysis.cancel(self.cat,identifier,{'one'}))
        self.assertEqual(self.count(),2)
        self.assertFalse(self.cat.setting('native_scenes_enabled')['one'])
        with self.cat.state() as c:self.assertEqual(c.execute('SELECT state FROM analysis_jobs WHERE id=?',(identifier,)).fetchone()[0],'cancelled')

    def test_indexing_started_after_discovery_defers_scenes(self):
        self.run_job();self.stamp='b'*64
        def action():
            with self.cat.state() as c:
                c.execute("INSERT INTO analysis_jobs(job_id,library,user_id,state,created,updated,payload,kind) VALUES(?,'one',1,'pending',1,1,'[]','semantic')",(str(uuid.uuid4()),))
        self.interleave(action)
        self.assertEqual(self.count(),1)

    def test_failure_backoff_committed_after_discovery_is_respected(self):
        self.run_job();self.stamp='b'*64
        def action():
            with self.cat.state() as c:c.execute("UPDATE scene_cache SET updated=?,last_error='generated temporary failure' WHERE library='one'",(int(time.time()),))
        self.interleave(action)
        self.assertEqual(self.count(),1)
        with self.cat.state() as c:c.execute('UPDATE scene_cache SET updated=0')
        with patch.object(scenes,'call',side_effect=self.bridge):scenes.automatic(self.cat,1)
        self.assertEqual(self.count(),2)

    def test_manual_refresh_still_forces_new_work_and_preserves_other_subscriptions(self):
        self.run_job();self.cat.setting('native_scenes_enabled',{'one':False,'other':False})
        fresh=scenes.enqueue(self.cat,'one',7)
        self.assertEqual(fresh['user_id'],7);self.assertEqual(self.count(),2)
        self.assertEqual(self.cat.setting('native_scenes_enabled'),{'one':True,'other':False})
        self.assertEqual(scenes.enqueue(self.cat,'one',8)['job_id'],fresh['job_id'])

    def processes(self,libraries,automatic=False):
        children=[];config=self.work/'workers.private.json';config.write_text(json.dumps(self.cfg),encoding='utf-8')
        for n,library in enumerate(libraries):
            output=self.work/('child-'+str(n)+'.json')
            arguments=[str(config),library,str(int(automatic)),str(self.work),str(len(libraries)),str(n),str(output)]
            if getattr(sys,'frozen',False) or Path(sys.executable).stem.lower().startswith('librephotos'):
                code=f"import runpy;runpy.run_path({str(Path(__file__).resolve())!r})['worker_main']({arguments!r})"
                photos=self.work/('worker-photos-'+str(n));photos.mkdir()
                command=[sys.executable,'--data-dir',str(self.work/('worker-data-'+str(n))),'--photos',str(photos),'manage','shell','-c',code]
            else:command=[sys.executable,str(Path(__file__).resolve()),'--worker',*arguments]
            log=(self.work/('worker-'+str(n)+'.log')).open('wb')
            process=subprocess.Popen(command,env={**os.environ},stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
            children.append((process,output,log))
        try:
            for process,output,_ in children:
                self.assertEqual(process.wait(45),0);self.assertTrue(json.loads(output.read_text(encoding='utf-8'))['passed'])
        finally:
            for process,_,log in children:
                if process.poll() is None:process.terminate();process.wait(10)
                log.close()

    def test_six_real_processes_merge_one_library_without_duplicate_active_jobs(self):
        self.cat.setting('native_scenes_enabled',{'one':True})
        self.processes(['one']*6,automatic=True)
        self.assertEqual(self.count(),1)

    def test_six_real_processes_enabling_different_libraries_do_not_lose_settings(self):
        libraries=['lib'+str(n) for n in range(6)]
        self.cfg['libraries']=[{**self.cfg['libraries'][0],'id':library} for library in libraries]
        self.cfg['currentLibrary']=libraries[0]
        self.cat=Catalog(self.cfg);self.cat.setting('native_scenes_enabled',{library:False for library in libraries})
        self.processes(libraries)
        self.assertEqual(self.count(),6)
        self.assertEqual(self.cat.setting('native_scenes_enabled'),{library:True for library in libraries})

    def test_status_cache_and_latest_job_share_one_wal_snapshot(self):
        identifier=self.run_job();old=self.cache()[0];new='b'*64;original=self.cat.state;committed=False
        @contextlib.contextmanager
        def traced():
            nonlocal committed
            with original() as c:
                def trace(sql):
                    nonlocal committed
                    if 'SELECT library,state,cursor,last_error FROM analysis_jobs' in sql and not committed:
                        committed=True
                        with original() as writer:
                            writer.execute("UPDATE scene_cache SET stamp=? WHERE library='one'",(new,))
                            writer.execute("UPDATE analysis_jobs SET state='failed',last_error='new snapshot' WHERE id=?",(identifier,))
                c.set_trace_callback(trace);yield c
        with patch.object(self.cat,'state',traced):value=scenes.status(self.cat,None)['libraries'][0]
        self.assertTrue(committed);self.assertEqual((value['stamp'],value['job']['state']),(old,'done'))
        value=scenes.status(self.cat,None)['libraries'][0]
        self.assertEqual((value['stamp'],value['job']['state']),(new,'failed'))

    def test_status_150000_history_rows_uses_latest_authorized_rows_with_bounded_sql(self):
        scenes.schema(self.cat)
        with self.cat.state() as c:
            c.executemany("INSERT INTO analysis_jobs(job_id,library,user_id,state,created,updated,payload,kind,cursor) VALUES(?,?,1,'done',1,1,'[]',?,?)",
                ((str(uuid.uuid4()),'other' if n%2 else 'one','semantic' if n%3 else 'scenes',n%9) for n in range(150000)))
            expected=tuple(c.execute("SELECT library,state,cursor,last_error FROM analysis_jobs WHERE kind='scenes' AND library='one' ORDER BY id DESC LIMIT 1").fetchone())
            before=c.execute('SELECT count(*),sum(id),sum(length(job_id)),sum(length(payload)),sum(length(errors)) FROM analysis_jobs').fetchone()
        original=self.cat.state;ticks=0;queries=[]
        @contextlib.contextmanager
        def counted():
            nonlocal ticks
            with original() as c:
                def progress():
                    nonlocal ticks
                    ticks+=1
                    return int(ticks>2500)
                c.set_progress_handler(progress,100);c.set_trace_callback(queries.append);yield c
        with patch.object(self.cat,'state',counted):value=scenes.status(self.cat,None)
        self.assertEqual(len(value['libraries']),1);self.assertEqual(tuple(value['libraries'][0]['job'].values()),expected)
        self.assertLess(ticks,2500,'Status traversed task history instead of the authorized latest row')
        with self.cat.state() as c:
            after=c.execute('SELECT count(*),sum(id),sum(length(job_id)),sum(length(payload)),sum(length(errors)) FROM analysis_jobs').fetchone()
            self.assertEqual(tuple(before),tuple(after))
            plan=' '.join(r[3] for r in c.execute("EXPLAIN QUERY PLAN SELECT library,state,cursor,last_error FROM analysis_jobs WHERE kind='scenes' AND library='one' ORDER BY id DESC LIMIT 1"))
        self.assertIn('analysis_scene_latest',plan)
        self.assertFalse(any("SELECT library,state,cursor,last_error FROM analysis_jobs WHERE kind='scenes' ORDER BY id" in q for q in queries))
        print('METRIC status_history_rows=150000 sqlite_vm_steps_upper='+str(ticks*100)+' plan='+plan,flush=True)

    def test_empty_grant_reads_no_other_library_status(self):
        self.run_job();original=self.cat.state;queries=[]
        @contextlib.contextmanager
        def traced():
            with original() as c:c.set_trace_callback(queries.append);yield c
        with patch.object(self.cat,'state',traced):value=scenes.status(self.cat,{'libraries':'[]'})
        self.assertEqual(value['libraries'],[])
        self.assertFalse(any(q.startswith('SELECT ') and ('FROM scene_cache' in q or "FROM analysis_jobs WHERE kind='scenes'" in q) for q in queries))

    def test_index_migration_keeps_old_duplicate_pending_and_finished_history_exact(self):
        self.run_job();self.job()
        with self.cat.state() as c:
            c.execute("INSERT INTO analysis_jobs(job_id,library,user_id,state,created,updated,payload,kind,errors) VALUES(?,'one',1,'pending',1,0,'[]','scenes','[{\"original\":123}]')",(str(uuid.uuid4()),))
            for name in ['analysis_scene_latest','analysis_scene_active','analysis_semantic_active_library']:c.execute('DROP INDEX '+name)
            before=[tuple(row) for row in c.execute('SELECT * FROM analysis_jobs ORDER BY id')]
        scenes.schema(self.cat);scenes.schema(self.cat)
        with self.cat.state() as c:
            self.assertEqual(before,[tuple(row) for row in c.execute('SELECT * FROM analysis_jobs ORDER BY id')])
            first=c.execute("SELECT job_id FROM analysis_jobs WHERE kind='scenes' AND state='pending' ORDER BY id LIMIT 1").fetchone()[0]
        self.assertEqual(scenes.enqueue(self.cat,'one',1)['job_id'],first)
        self.assertEqual(self.count(),3)

def worker_main(arguments):
    config,library,automatic,directory,count,identity,output=arguments
    child_enqueue(json.loads(Path(config).read_text(encoding='utf-8')),library,bool(int(automatic)),directory,int(count),identity,output)

if __name__=='__main__':
    fixture.W=W
    if '--worker' in sys.argv:worker_main(sys.argv[2:])
    else:unittest.main(verbosity=2)
