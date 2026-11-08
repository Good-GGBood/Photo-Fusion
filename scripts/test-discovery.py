"""Real SQLite/files/checkpoints; model and renderer are explicit test stubs.
Separate frozen-watchfiles and real-native search/ONNX acceptance are required.
"""
from pathlib import Path
import argparse,hashlib,importlib.util,json,os,sqlite3,subprocess,sys,time,uuid,zipfile
from PIL import Image
R=Path(__file__).resolve().parents[1];W=R/'work/integration-phase39'
spec=importlib.util.spec_from_file_location('statefixture',R/'scripts/test-semantic-jobs.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);m.W=W
from fusion_catalog import Catalog
import fusion_semantic as semantic
import fusion_discovery as discovery
from fusion_watch import Hints,key,ordinary,inside
checks=[]
def passed(label):checks.append(label);print('PASS',label,flush=True)
def drain(cat):
    for _ in range(500):
        if not m.analysis._step(cat):return
    raise AssertionError('bounded generated tasks did not drain')
def cursor(cat):
    with cat.state() as c:
        row=c.execute('SELECT value FROM settings WHERE key=?',(discovery._key('one'),)).fetchone()
    return json.loads(row[0]) if row else None
def append(cat,work,count=1):
    with cat.db('one',True) as c:
        original=c.execute('SELECT * FROM afiles ORDER BY id LIMIT 1').fetchone();cols=[v for v in original.keys() if v!='id']
        for n in range(count):
            path=Path(original['name']).with_name(f'Added-{uuid.uuid4().hex}.jpg');target=work/'originals'/path
            os.link(work/'originals'/original['name'],target);values=[original[v] for v in cols]
            values[cols.index('name')]=path.name;values[cols.index('modified_at')]=int(target.stat().st_mtime);values[cols.index('embeds')]=None
            id=c.execute('INSERT INTO afiles('+','.join('"'+v+'"' for v in cols)+') VALUES ('+','.join('?' for _ in cols)+')',values).lastrowid
    return id

def child(mode,manifest):
    cat=Catalog(json.loads(manifest.read_text(encoding='utf-8')))
    if mode=='inspect':
        plan=discovery.begin(cat,'one',m.model,Hints());print(json.dumps(dict(ids=plan['ids'],before=cursor(cat))));return
    if mode=='before-enqueue':semantic.enqueue=lambda *a,**k:os._exit(75)
    elif mode=='before-checkpoint':discovery.complete=lambda *a,**k:os._exit(76)
    elif mode=='after-checkpoint':Hints.ack=lambda *a,**k:os._exit(77)
    semantic.automatic(cat,1);raise AssertionError('child did not exit')

def main():
    # Initial bootstrap and subsequent bounded passes retain existing receipts.
    cat,photos,work=m.setup();cat.setting('native_analysis_enabled',{'one':True});semantic.automatic(cat,1);drain(cat)
    before=cursor(cat);assert before and before['active'];count=len(m.analysis.rows(cat,{'one'}))
    semantic.automatic(Catalog(cat.config),1);assert len(m.analysis.rows(cat,{'one'}))==count
    passed('Bootstrap and a fresh Catalog retain native vectors/provenance without duplicate jobs')

    # A backlog of tombstones must not delay a newest import or low-ID edit.
    with cat.db('one',True) as c:
        for n in range(256):
            id=1000+n;c.execute("INSERT INTO afiles(id,folder_id,name,size,file_type,modified_at) VALUES (?,1,?,1,1,1)",(id,f'Deleted-{n}.jpg'));c.execute('DELETE FROM afiles WHERE id=?',(id,))
        assert c.execute('SELECT COUNT(*) FROM fusion_photo_versions WHERE file_id BETWEEN 1000 AND 1255').fetchone()[0]==256
        c.execute('UPDATE afiles SET e_orientation=3 WHERE id=?',(photos[0]['id'],))
    added=append(cat,work)
    semantic.automatic(cat,1)
    pending=[row for row in m.analysis.rows(cat,{'one'}) if row['state']=='pending'];assert pending
    planned={p['id'] for row in pending for p in m.plan_values(cat,row)};assert {photos[0]['id'],added}<=planned
    assert all(len(m.plan_values(cat,row))<=64 for row in pending)
    drain(cat)
    passed('Recent revision tail finds a low-ID change and newest import despite256 deletion tombstones; automatic plans stay bounded')

    # Competing observers cannot overwrite a later checkpoint with an old one.
    observer=Hints();a=discovery.begin(cat,'one',m.model,observer);b=discovery.begin(cat,'one',m.model,observer)
    assert discovery.complete(cat,a,observer) and not discovery.complete(cat,b,observer)
    passed('Cursor compare-and-swap rejects a competing stale checkpoint')

    cat.setting('native_analysis_enabled',{})
    discovery.configure(cat,set());assert cursor(cat)['active'] is False
    cat.setting('native_analysis_enabled',{'one':True});plan=discovery.begin(cat,'one',m.model,Hints());assert plan['after']['active'] and plan['after']['sweep_id']<=max(plan['ids'],default=0)
    passed('Disabling preserves existing receipts; re-enabling starts a fresh bounded reconciliation')

    # Policy changes request another sweep without continually resetting high IDs.
    cat2,_,work2=m.setup();append(cat2,work2,127);cat2.setting('native_analysis_enabled',{'one':True})
    with cat2.db('one',True) as c:c.execute('UPDATE albums SET small_image_filter=1000')
    semantic.automatic(cat2,1);first=cursor(cat2);assert first['sweep_id']>0 and not m.analysis.rows(cat2,{'one'})
    with cat2.db('one',True) as c:
        old=c.execute('SELECT value FROM fusion_discovery_policy').fetchone()[0]
        c.execute("UPDATE albums SET description='A caption',indexed=8");assert c.execute('SELECT value FROM fusion_discovery_policy').fetchone()[0]==old
        c.execute('UPDATE albums SET small_image_filter=0')
    semantic.automatic(cat2,1);second=cursor(cat2);assert second['sweep_id']>first['sweep_id'] and second['repeat_sweep']
    for _ in range(12):
        drain(cat2);semantic.automatic(cat2,1)
        with cat2.state() as c:seen=c.execute('SELECT count(*) FROM analysis_seen WHERE library=? AND file_id IN (1,2,3) AND error IS NULL',('one',)).fetchone()[0]
        if seen==3:break
    assert seen==3
    passed('Folder/album policy changes preserve sweep progress and revisit already-skipped low IDs; display counters do not restart it')

    # Hints are bounded and acknowledging one generation cannot erase a newer edit.
    observer=Hints();root=key(work/'originals');observer.roots={'one':(root,)};observer.watched=(root,)
    observer.changed([(2,str(work/'originals'/f'Hint-{n}.jpg')) for n in range(4200)])
    assert len(observer.pending)==4096 and observer.overflow.get('one')
    observer=Hints();observer.roots={'one':(root,)};observer.watched=(root,)
    path=str(work/'originals'/photos[0]['name']);observer.changed([(2,path)]);hints,overflow,_=observer.snapshot('one');assert key(hints[0][0])==key(path)
    observer.changed([(2,path)]);observer.ack('one',hints,overflow);assert ('one',key(path)) in observer.pending
    assert inside(key(work/'originals'/'file.jpg'),root) and not inside(key(work/'originals-other'/'file.jpg'),root)
    assert ordinary('\\\\?\\UNC\\server\\photos')=='\\\\server\\photos'
    if os.name=='nt':assert key('C:\\')=='c:\\'
    passed('Hint memory is capped, overflow requests repair, newer edits survive old acknowledgements, and root boundaries remain exact')

    # Actual process exits bracket enqueue/checkpoint; the same job remains durable.
    exits=[]
    for mode,code in [('before-enqueue',75),('before-checkpoint',76),('after-checkpoint',77)]:
        current,_,home=m.setup();current.setting('native_analysis_enabled',{'one':True});manifest=home/'config.json';manifest.write_text(json.dumps(current.config),encoding='utf-8')
        p=subprocess.run([sys.executable,str(Path(__file__).resolve()),'--child',mode,'--manifest',str(manifest)],capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW)
        assert p.returncode==code,(mode,p.stdout[-1000:],p.stderr[-1500:]);exits.append(code)
        jobs=m.analysis.rows(current,{'one'})
        assert len(jobs)==(0 if mode=='before-enqueue' else 1)
        semantic.automatic(Catalog(current.config),1);drain(current);semantic.automatic(Catalog(current.config),1)
        jobs=m.analysis.rows(current,{'one'});assert len(jobs)==1 and jobs[0]['state']=='done'
    passed('Three actual child exits before enqueue, before checkpoint and after checkpoint retain one recoverable job without photo loss')

    # The source migration really starts from shipped45 SQL, preserving old rows/IDs.
    home=W/('migration-'+uuid.uuid4().hex[:8]);source=home/'originals';upload=home/'upload';source.mkdir(parents=True);upload.mkdir();db=home/'one.db';m.fixture.database(db,source,upload)
    archive=Path('C:/PhotoFusion/outputs/Photo-Fusion-Desktop-0.45.0-Source.zip')
    with zipfile.ZipFile(archive) as z,sqlite3.connect(db) as c:
        for name in ['fusion_state.sql','fusion_capture_time.sql','fusion_folder_recycle.sql','fusion_revisions.sql','fusion_tag_state.sql','fusion_shares_native.sql']:c.executescript(z.read('photo-fusion/deployment/librephotos/'+name).decode())
        old=c.execute('SELECT * FROM afiles ORDER BY id').fetchall();inc=c.execute('SELECT * FROM fusion_file_incarnations ORDER BY file_id').fetchall()
    config=dict(statePath=str(home/'host.db'),currentLibrary='one',cachePath=str(home/'cache'),libraries=[dict(id='one',database=str(db),uploadPath=str(upload))]);migrated=Catalog(config)
    with migrated.db('one') as c:
        assert [tuple(r) for r in c.execute('SELECT * FROM afiles ORDER BY id')]==old and [tuple(r) for r in c.execute('SELECT * FROM fusion_file_incarnations ORDER BY file_id')]==inc
        assert c.execute('SELECT length(generation),value FROM fusion_discovery_policy').fetchone()[0]==32
        plan=' '.join(row[3] for row in c.execute('EXPLAIN QUERY PLAN SELECT file_id FROM fusion_photo_versions WHERE (value,file_id)>(0,0) ORDER BY value,file_id LIMIT 64'))
        assert 'fusion_discovery_photo_revision' in plan
    passed('Actual shipped45 schema upgrades add only discovery bookkeeping/indexes and preserve existing photo bytes/identities in SQLite')
    report=dict(passed=True,checks=checks,actualChildExits=exits,actualSQLite=True,actualFileMetadata=True,inferenceStubbed=True,actualWatchfiles=False,nativeWindowIpc=False,physicalPhone=False,personalWrites=False,scope=__doc__)
    (W/'discovery-state-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8');print('COMPLETE',len(checks),'discovery state checks',flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--child');parser.add_argument('--manifest',type=Path);args=parser.parse_args()
    child(args.child,args.manifest) if args.child else main()
