"""Real isolated SQLite task lifecycle; native RPC responses deliberately stubbed."""
from pathlib import Path
import contextlib,hashlib,importlib.util,json,sqlite3,sys,time,uuid
from PIL import Image
R=Path(__file__).resolve().parents[1];W=R/'work/phase5/media-queue';root=W/('queue-'+uuid.uuid4().hex[:8]);root.mkdir(parents=True)
sys.path.insert(0,str(R/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_native import NativeUnavailable
import fusion_media_jobs as jobs
import fusion_analysis as analysis
spec=importlib.util.spec_from_file_location('host_fixture',R/'scripts/test-desktop-host.py');fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
source=root/'source';source.mkdir();upload=root/'upload';upload.mkdir();db=root/'catalog.db';fixture.database(db,source,upload)
for name,color in [('one.jpg','blue'),('two.jpg','green')]:Image.new('RGB',(100,100),color).save(upload/name)
cfg=dict(statePath=str(root/'state.db'),currentLibrary='one',cachePath=str(root/'cache'),libraries=[dict(id='one',name='Queue fixture',database=str(db),uploadPath=str(upload))]);cat=Catalog(cfg);ids=cat.import_uploads('one');assert len(ids)==2
before={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in [*source.iterdir(),*upload.iterdir()]};checks=[]
def check(s):checks.append(s);print('PASS '+s)
def row(job):
 with cat.state() as c:return dict(c.execute('SELECT * FROM analysis_jobs WHERE id=?',(job['id'],)).fetchone())
def clear():
 with cat.state() as c:c.execute('DELETE FROM analysis_jobs')
def response(*args):return dict(updated=True,paired=0)
original=jobs.call
try:
 plan=jobs.candidates(cat,'one');assert {p['id'] for p in plan}==set(ids);assert not jobs.candidates(cat,'one',[1]);check('Only the approved upload tree enters a repair plan; original-folder rows stay out')
 with cat.db('one',True) as c:c.execute('UPDATE afiles SET live_photo_video_id=? WHERE id=?',(ids[1],ids[0]))
 assert not cat.photos(only_id=ids[1]);assert jobs.candidates(cat,'one',[ids[1]])[0]['id']==ids[1];check('A hidden companion remains eligible for its queued metadata step without reappearing publicly')
 still=cat.photos(only_id=ids[0])[0]
 assert cat.pig(still,1)['type']==cat.sync_photo(still,1)['type']=='motion_photo'
 plain=dict(still,live_photo_video_id=None,motion_photo_offset=None)
 assert cat.pig(plain,1)['type']==cat.sync_photo(plain,1)['type']=='image'
 embedded=dict(plain,motion_photo_offset=321)
 assert cat.pig(embedded,1)['type']==cat.sync_photo(embedded,1)['type']=='motion_photo'
 from fusion_media import VIDEO
 movie=dict(still,file_type=VIDEO,duration=15700)
 assert cat.pig(movie,1)['type']==cat.sync_photo(movie,1)['type']=='video'
 assert float(cat.pig(movie,1)['video_length'])==15.7 and cat.sync_photo(movie,1)['video_length_ms']==15700
 check('Grid and sync labels agree for stills, paired and embedded motion photos, and videos')
 a=jobs.enqueue(cat,'one',1,[ids[0]]);b=jobs.enqueue(cat,'one',1,ids);assert a['id']==b['id'] and len(json.loads(row(a)['payload']))==2;check('Repeated/merged submissions preserve one durable job and deduplicate exact photo versions')
 clear();job=jobs.enqueue(cat,'one',1,[ids[0]])
 def offline(*args):raise NativeUnavailable('Fixture connection interrupted')
 jobs.call=offline
 try:jobs.step(cat);raise AssertionError('Expected transient failure')
 except NativeUnavailable:pass
 state=row(job);assert state['state']=='pending' and state['cursor']==0 and state['errors']=='[]';check('Connection interruption retains the cursor and pending work instead of failing every file')
 jobs.call=response;assert jobs.step(cat);state=row(job);assert state['state']=='done' and state['cursor']==1;check('A later worker resumes pending work and completes it')
 clear();job=jobs.enqueue(cat,'one',1,[ids[0]])
 def append(*args):jobs.enqueue(cat,'one',1,[ids[1]]);return response()
 jobs.call=append;jobs.step(cat);state=row(job);assert state['state']=='pending' and state['cursor']==1 and len(json.loads(state['payload']))==2;jobs.call=response;jobs.step(cat);assert row(job)['state']=='done';check('Upload completion during parsing appends work without a stale snapshot losing the new item')
 clear();job=jobs.enqueue(cat,'one',1,[ids[0]])
 def steal(*args):
  with cat.state() as c:c.execute("UPDATE analysis_jobs SET state='pending',lease='new-worker' WHERE id=?",(job['id'],))
  return response()
 jobs.call=steal;jobs.step(cat);state=row(job);assert state['lease']=='new-worker' and state['state']=='pending' and state['cursor']==0;check('A stale worker cannot publish its cursor or terminal state after losing its lease')
 clear();job=jobs.enqueue(cat,'one',1,ids);cat.setting('native_analysis_enabled',{'one':True})
 def cancel(*args):analysis.cancel(cat,job['id'],{'one'});return response()
 jobs.call=cancel;jobs.step(cat);state=row(job);assert state['state']=='cancelled' and state['cursor']==0 and cat.setting('native_analysis_enabled')=={'one':True};check('Cancellation fences in-flight task-state publication and does not disable the separate AI subscription')
 clear();job=jobs.enqueue(cat,'one',1,ids);count=0
 def corrupt(*args):
  global count
  count+=1
  return {'error':'Fixture unsupported codec'} if count==1 else response()
 jobs.call=corrupt;jobs.step(cat);assert row(job)['state']=='pending';jobs.step(cat);state=row(job);assert state['state']=='failed' and state['cursor']==2 and len(json.loads(state['errors']))==1;check('Per-file codec failure is recorded while later files still run')
 clear();job=jobs.enqueue(cat,'one',1,[ids[0]])
 with cat.db('one',True) as c:c.execute('UPDATE afiles SET modified_at=modified_at+1 WHERE id=?',(ids[0],))
 def never(*args):raise AssertionError('Old version must not reach native parser')
 jobs.call=never;jobs.step(cat);assert row(job)['state']=='failed';check('An outdated file version is rejected before native work')
 p=cat.photos(only_id=ids[0])[0];outside=root/'outside.preview';outside.write_bytes(b'not-exposed')
 jobs.call=lambda *args:dict(path=str(outside),key='outside',bytes=outside.stat().st_size)
 try:jobs.preview(cat,p);raise AssertionError('Outside cache path must be refused')
 except NativeUnavailable:pass
 jobs.call=lambda *args:{'error':'Codec unavailable'}
 try:jobs.preview(cat,p);raise AssertionError('Codec error must be permanent per-file')
 except NativeUnavailable:raise AssertionError('Codec failure must not become engine connection failure')
 except ValueError:pass
 check('Preview output is constrained to the native cache and distinguishes codec failure from transport loss')
 assert before=={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in [*source.iterdir(),*upload.iterdir()]};check('Every generated source/upload byte remains unchanged')
 value=analysis.wire(row(job),None);assert value['job_type']==903 and '实况' in value['job_type_str'];check('Media work has its own visible task label instead of pretending to be AI inference')
 (W/'media-queue-report.json').write_text(json.dumps(dict(passed=True,checks=checks,fixture=str(root),scope='Actual production queue/SQLite with deliberately stubbed native RPC to test interruptions and races; not parser/codec/native GUI end-to-end'),indent=2),encoding='utf-8')
finally:jobs.call=original
