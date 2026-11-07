"""Real SQLite/WAL task history; generated data only, no HTTP/UI/inference claims."""
from pathlib import Path
import contextlib,hashlib,json,os,sqlite3,sys,threading,time,tracemalloc,uuid
from urllib.parse import urlencode
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,os.environ.get('FUSION_HISTORY_ADAPTER',str(ROOT/'deployment/librephotos')))
import fusion_analysis as analysis
import fusion_analysis_plan as plans
import fusion_job_views as views

class Query(dict):
    def copy(self):return Query(self)
    def urlencode(self):return urlencode(self)

class Request:
    path='/api/jobs/'
    def __init__(self,**query):self.GET=Query({key:str(value) for key,value in query.items()})

class Catalog:
    def __init__(self,home):
        self.path=home/'history.db';self.config=dict(libraries=[dict(id='one',name='图库一'),dict(id='two',name='Private')]);self.trace=[]
        with self.state() as c:c.execute('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)')
        analysis.schema(self)
    @contextlib.contextmanager
    def state(self):
        c=sqlite3.connect(self.path,timeout=10);c.row_factory=sqlite3.Row;c.execute('PRAGMA journal_mode=WAL');c.set_trace_callback(self.trace.append)
        try:yield c;c.commit()
        except BaseException:c.rollback();raise
        finally:c.close()

def insert(cat,errors='[]',library='one',kind='semantic',state='done',payload='[]'):
    with cat.state() as c:
        return c.execute('INSERT INTO analysis_jobs(job_id,library,user_id,state,created,updated,payload,errors,kind) VALUES (?,?,1,?,10,10,?,?,?)',(str(uuid.uuid4()),library,state,payload,errors,kind)).lastrowid

def run(home):
    home.mkdir(parents=True,exist_ok=False);cat=Catalog(home);checks=[];metrics={}
    def passed(label):checks.append(label);print('PASS',label,flush=True)
    def detail(id,**params):return views.detail(Request(**params),cat,{'one'},None,id)
    def listing(**params):return views.listing(Request(**params),cat,{'one'},None)
    raw='["bad 中文",true,false,null,123456789012345678901234567890,1.2345678901234567,-0.0,{"message":"nested","source_key":"keep"},[1,2]]'
    id=insert(cat,raw);expected=json.loads(raw)
    assert detail(id)['result']['errors']==expected
    assert detail(id,errors_limit=3,errors_offset=3)['result']['errors']==expected[3:6]
    with cat.state() as c:assert c.execute('SELECT errors FROM analysis_jobs WHERE id=?',(id,)).fetchone()[0]==raw
    passed('Legacy full/default and bounded reads preserve mixed JSON/huge integer values and original raw history')
    migrating=insert(cat,raw,state='pending')
    with cat.state() as c:plans.ensure(c,migrating)
    assert detail(migrating)['result']['errors']==expected
    with cat.state() as c:
        values=[r[0] for r in c.execute('SELECT payload FROM analysis_plan_errors WHERE job_id=? ORDER BY position',(migrating,))]
    assert values[4]=='123456789012345678901234567890' and values[5]=='1.2345678901234567' and values[6]=='-0.0'
    passed('Existing forward migration preserves raw numeric lexemes, positions and the same task ID')
    for corrupt in ['{broken','{}','null','"not array"']:
        broken=insert(cat,corrupt)
        value=detail(broken,errors_limit=25);assert value['fusion_job']['error_count']==1 and value['result']['errors']==[views.CORRUPT]
        with cat.state() as c:assert c.execute('SELECT errors FROM analysis_jobs WHERE id=?',(broken,)).fetchone()[0]==corrupt
    passed('Corrupt and non-array legacy history returns a readable diagnostic while retaining original bytes')
    private=insert(cat,'[{"message":"secret"}]',library='two')
    try:detail(private);raise AssertionError('ungranted task leaked')
    except PermissionError:pass
    assert views.listing(Request(errors_limit=0),cat,set(),None)['count']==0
    for params in [dict(errors_limit=101),dict(errors_limit=-1),dict(errors_offset=-1),dict(errors_offset=1),dict(errors_limit=1,errors_offset=2**63),dict(task_anchor=-1),dict(task_anchor=2**63),dict(page=2**63)]:
        try:listing(**params);raise AssertionError(params)
        except ValueError:pass
    try:views.listing(Request(task_anchor=-1),cat,set(),None);raise AssertionError('empty library invalid anchor accepted')
    except ValueError:pass
    passed('Library scope, empty grants and numeric bounds are enforced before history/error disclosure')
    for n in range(32):insert(cat,json.dumps([f'error-{n}']))
    first=listing(page_size=7,errors_limit=0);anchor=first['fusion_task_anchor'];ids=[r['id'] for r in first['results']]
    new=insert(cat);page=2
    while True:
        value=listing(page_size=7,page=page,errors_limit=0,task_anchor=anchor);ids.extend(r['id'] for r in value['results'])
        assert value['count']==first['count'] and all(r['result']['errors']==[] for r in value['results'])
        if not value['next']:break
        assert f'task_anchor={anchor}' in value['next'] and 'errors_limit=0' in value['next'];page+=1
    assert new not in ids and len(ids)==len(set(ids))==first['count'] and new in [r['id'] for r in listing()['results']]
    passed('Anchored multi-page history excludes new insertions without repeats/missing tasks; refresh includes new work')
    bulk=insert(cat)
    with cat.state() as c:
        plans.create(c,bulk)
        c.executemany('INSERT INTO analysis_plan_errors VALUES (?,?,NULL,?)',((bulk,n,json.dumps(dict(message='失败 '+str(n),source_key='generated-source'))) for n in range(50000)))
        c.execute('UPDATE analysis_plans SET error_count=50000 WHERE job_id=?',(bulk,))
    tracemalloc.start();started=time.perf_counter();summary=listing(errors_limit=0,page_size=20);_,peak=tracemalloc.get_traced_memory();tracemalloc.stop()
    metrics.update(summarySeconds=time.perf_counter()-started,summaryPythonPeakBytes=peak,normalizedErrors=50000)
    assert peak<2_000_000 and all(r['result']['errors']==[] for r in summary['results'])
    last=detail(bulk,errors_limit=25,errors_offset=49975)
    assert len(last['result']['errors'])==25 and last['result']['errors'][-1]['message']=='失败 49999'
    assert last['fusion_job']['errors_page']==dict(offset=49975,limit=25,returned=25,total=50000,has_more=False,next_offset=None)
    empty=detail(bulk,errors_limit=25,errors_offset=50000);assert empty['result']['errors']==[]
    assert detail(bulk,errors_limit=0)['result']['error_count']==50000
    passed('50,000 normalized errors: summary loads none, details load at most25 with stable order, counts and final/empty pages')
    for normalized in [False,True]:
        concurrent=insert(cat,'["first"]',state='pending')
        if normalized:
            with cat.state() as c:plans.ensure(c,concurrent)
        go=threading.Event();written=threading.Event();failures=[]
        def writer():
            try:
                assert go.wait(10)
                with cat.state() as c:
                    if normalized:plans.error(c,concurrent,dict(message='second'))
                    else:c.execute('UPDATE analysis_jobs SET errors=? WHERE id=?',('["first","second"]',concurrent))
            except BaseException as e:failures.append(str(e))
            finally:written.set()
        thread=threading.Thread(target=writer);thread.start();original=views._errors
        def interleave(c,row,offset,limit):
            assert c.in_transaction;go.set();assert written.wait(10);return original(c,row,offset,limit)
        views._errors=interleave
        try:
            snapshot=detail(concurrent,errors_limit=25)
            assert snapshot['fusion_job']['error_count']==1 and snapshot['result']['errors']==['first']
        finally:views._errors=original;go.set();thread.join(10)
        assert not failures and not thread.is_alive()
        assert detail(concurrent,errors_limit=25)['fusion_job']['error_count']==2
    passed('Actual concurrent WAL writer commits between header/error reads: each normalized/legacy response retains one coherent snapshot')
    with cat.state() as c:
        c.execute('UPDATE analysis_jobs SET errors=? WHERE id=?',('["edited"]',id))
        assert c.execute('SELECT legacy_error_count FROM analysis_jobs WHERE id=?',(id,)).fetchone()[0]==1
    assert detail(id)['result']['errors']==['edited']
    pending=insert(cat,state='pending');cat.trace.clear();cancelled=analysis.cancel(cat,pending,{'one'},include_errors=False)
    assert not any('CASE WHEN p.job_id IS NULL THEN j.errors' in query for query in cat.trace)
    assert cancelled['state']=='cancelled' and detail(pending,errors_limit=0)['cancelled']
    passed('Cached legacy totals follow updates; cancellation retains same task and existing subscription semantics')
    return dict(passed=True,checks=checks,metrics=metrics,sqliteVersion=sqlite3.sqlite_version,pythonVersion=sys.version,scope=__doc__,sourceSha256={p.relative_to(ROOT).as_posix():hashlib.sha256(p.read_bytes()).hexdigest() for p in [Path(analysis.__file__),Path(plans.__file__),Path(views.__file__)]})

if __name__=='__main__':
    target=Path(sys.argv[1]) if len(sys.argv)>1 else ROOT/'work/integration-phase41'/('history-'+uuid.uuid4().hex[:8])
    report=run(target);(target/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
