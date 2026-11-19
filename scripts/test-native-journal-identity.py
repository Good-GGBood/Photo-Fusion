"""Real native scans/discovery interleaved with bundled-Python file journals.

Generated BMPs, current native SQLite, one fresh ONNX encode reused as the
preservation sentinel, and real worker exit/recovery. Not HTTP/GUI/phone or
natural-photo relevance acceptance.
"""
from pathlib import Path
import argparse,base64,hashlib,json,os,sqlite3,struct,subprocess,sys,time,uuid

ROOT=Path(__file__).resolve().parents[1]
SERVICE='t_cloud::semantic_fixture::shared_semantic_real_native_fixture_service'


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


if len(sys.argv)>1 and sys.argv[1]=='--child':
    sys.path.insert(0,str(ROOT/'deployment/librephotos'))
    from fusion_catalog import Catalog
    from fusion_local_files import perform
    data=json.loads(Path(sys.argv[2]).read_text(encoding='utf-8'))
    perform(Catalog(data['config']),data['request'],lambda point:os._exit(77) if point==sys.argv[3] else None)
    raise SystemExit('requested journal exit point was not reached')


def main(binary,project):
    from PIL import Image
    sys.path.insert(0,str(ROOT/'deployment/librephotos'))
    from fusion_catalog import Catalog
    from fusion_local_files import ORIGIN
    from fusion_file_execution import marker_path
    from fusion_native import call,NativeUnavailable

    home=project/'work/integration-phase35'/('journal-'+uuid.uuid4().hex[:8])
    upload=home/'native/one/upload';upload.mkdir(parents=True)
    for name,color in [('rename.bmp','red'),('move.bmp','green'),('recover.bmp','blue')]:
        Image.new('RGB',(64,48),color).save(upload/name)
    native=home/'native';spec=home/'spec.json'
    spec.write_text(json.dumps(dict(work=str(native.resolve()),resources=str(project/'src-tauri/resources/models'))))
    env=dict(os.environ,PYTHONDONTWRITEBYTECODE='1',PYTHONUTF8='1',FUSION_SEMANTIC_FIXTURE=str(spec.resolve()))
    env['PATH']=str(binary.parent.parent)+os.pathsep+env['PATH']
    bundled=ROOT/'src-tauri/resources/mobile/python/python.exe'
    assert bundled.is_file(),'stage the pinned complete desktop Python first'
    log=(home/'native.log').open('wb')
    process=subprocess.Popen([str(binary),SERVICE,'--exact','--ignored','--nocapture','--test-threads=1'],cwd=project/'src-tauri',env=env,stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
    checks=[]
    def passed(message):
        checks.append(message);print('PASS',message,flush=True)
    try:
        ready=native/'native-ready-private.json';deadline=time.monotonic()+150
        while not ready.exists():
            if process.poll() is not None or time.monotonic()>deadline:
                raise AssertionError((home/'native.log').read_text(errors='replace')[-2500:])
            time.sleep(.15)
        cfg=json.loads(ready.read_text(encoding='utf-8-sig'))
        for library in cfg['libraries']:library['database']=library['database'].removeprefix('\\\\?\\')
        cfg.update(enabled=False,currentLibrary='one',statePath=str(home/'host.db'))
        cat=Catalog(cfg)
        database=cfg['libraries'][0]['database']
        def db():
            connection=sqlite3.connect(database);connection.row_factory=sqlite3.Row
            return connection
        def record(id):
            with db() as c:
                a=dict(c.execute('SELECT * FROM afiles WHERE id=?',(id,)).fetchone())
                f=dict(c.execute('SELECT * FROM afolders WHERE id=?',(a['folder_id'],)).fetchone())
                saved_identity=c.execute('SELECT volume_id,object_id,sha256 FROM fusion_file_identity WHERE file_id=?',(id,)).fetchone()
                identity=tuple(saved_identity) if saved_identity else None
            p=cat.photos({'libraries':'["one"]'},only_id=id)[0]
            return dict(id=id,name=a['name'],folder=a['folder_id'],path=str(Path(f['path'])/a['name']).removeprefix('\\\\?\\'),
                        favorite=a['is_favorite'],embeds=a['embeds'],incarnation=p['incarnation'],identity=identity)
        def worker(request=None,recover=False):
            payload=dict(config=cfg,request=request,recover=recover)
            p=subprocess.run([str(bundled),'-B',str(ROOT/'deployment/librephotos/fusion_local_files.py')],input=json.dumps(payload).encode(),capture_output=True,env=env,timeout=60,creationflags=subprocess.CREATE_NO_WINDOW)
            assert p.returncode==0,p.stderr[-1500:]
            value=json.loads(p.stdout)
            assert value['ok'],value
            return value['value']
        def job(id,action,**values):
            return dict(origin=ORIGIN,library='one',file_id=id,file_path=record(id)['path'],
                        action=action,operation_id=str(uuid.uuid4()),**values)
        with db() as c:
            ids=dict(c.execute('SELECT name,id FROM afiles'))
            album=c.execute('SELECT album_id FROM afolders LIMIT 1').fetchone()[0]
            initial=c.execute('SELECT count(*) FROM afiles').fetchone()[0]
        status=call(cfg,'status')
        expected_version=json.loads((ROOT/'src-tauri/tauri.conf.json').read_text(encoding='utf-8-sig'))['version']
        assert status['version']==expected_version,'Use a freshly built matching-version native test binary'
        encoded=call(cfg,'image',dict(image=base64.b64encode((upload/'rename.bmp').read_bytes()).decode()))
        vector=struct.pack('<512f',*encoded['embedding'])
        assert status['loaded'] and len(vector)==2048
        cat.photos()
        with db() as c:
            c.execute("INSERT INTO atags(name) VALUES ('Journal preservation')")
            tag=c.execute('SELECT last_insert_rowid()').fetchone()[0]
            for id in ids.values():
                c.execute('UPDATE afiles SET is_favorite=1,embeds=? WHERE id=?',(vector,id))
                c.execute('INSERT INTO afile_tags(file_id,tag_id) VALUES (?,?)',(id,tag))
        original={id:record(id) for id in ids.values()}
        def retained(id):
            value=record(id);old=original[id]
            assert value['favorite']==1 and value['embeds']==vector and value['incarnation']==old['incarnation']
            assert value['identity']==old['identity']
            with db() as c:assert c.execute('SELECT count(*) FROM afile_tags WHERE file_id=? AND tag_id=?',(id,tag)).fetchone()[0]==1
            return value
        def count():
            with db() as c:return c.execute('SELECT count(*) FROM afiles').fetchone()[0]
        def register(path):
            path=Path(str(path).removeprefix('\\\\?\\'))
            return call(cfg,'discovery_register',dict(library='one',album_id=album,relative_path=str(Path(path).relative_to(upload)),sha256=sha(path)))
        request=job(ids['rename.bmp'],'rename',name='journal-renamed.bmp')
        worker(request)
        call(cfg,'semantic_fixture_scan',dict(library='one'))
        renamed=retained(ids['rename.bmp']);assert renamed['name']=='journal-renamed.bmp' and count()==initial
        register(renamed['path']);register(renamed['path']);worker(request)
        assert count()==initial
        passed('Bundled journal rename, native rescan, duplicate discovery and replay preserve native ID, incarnation, tag, favorite and real vector bytes')

        target=upload/'target';target.mkdir()
        Image.new('RGB',(64,48),'yellow').save(target/'seed.bmp');register(target/'seed.bmp')
        with db() as c:
            folder=c.execute("SELECT folder_id FROM afiles WHERE name='seed.bmp'").fetchone()[0]
            declared_target=c.execute('SELECT path FROM afolders WHERE id=?',(folder,)).fetchone()[0]
        request=job(ids['move.bmp'],'move',target_path=str(target),target_folder_id=folder,policy='keep_both')
        worker(request);moved=retained(ids['move.bmp'])
        register(moved['path']);call(cfg,'semantic_fixture_scan',dict(library='one'));worker(request)
        assert retained(ids['move.bmp'])['folder']==folder and count()==initial+1
        passed('Same-album folder move converges with native discovery without duplicate records or lost metadata')

        request=job(ids['recover.bmp'],'rename',name='recovered.bmp')
        private=home/'recovery-private.json';private.write_text(json.dumps(dict(config=cfg,request=request)))
        child=subprocess.run([str(bundled),'-B',str(Path(__file__).resolve()),'--child',str(private),'moved:0'],env=env,capture_output=True,timeout=60,creationflags=subprocess.CREATE_NO_WINDOW)
        assert child.returncode==77,child.stderr[-2000:]
        assert marker_path(cat,'one').exists()
        before=record(ids['recover.bmp'])
        try:register(upload/'recovered.bmp')
        except NativeUnavailable:pass
        else:raise AssertionError('native discovery crossed an unfinished journal barrier')
        call(cfg,'semantic_fixture_scan',dict(library='one'))
        assert record(ids['recover.bmp'])==before and count()==initial+1
        worker(recover=True);worker(request);worker(recover=True)
        recovered=retained(ids['recover.bmp'])
        assert recovered['name']=='recovered.bmp' and not marker_path(cat,'one').exists()
        register(recovered['path'])
        assert count()==initial+1
        passed('An actual worker exit blocks competing native scan/discovery; repeated recovery commits one receipt and preserves photo state')

        alias=upload/'journal-link.bmp';os.link(renamed['path'],alias)
        register(alias);assert count()==initial+1
        alias.unlink();call(cfg,'semantic_fixture_scan',dict(library='one'));retained(ids['rename.bmp'])
        passed('A hard-link hint after journal commit does not duplicate the photo or replace its authoritative path')

        # Copy metadata is read from the real decoded row; this does not claim
        # to exercise the separate native copy-preparation command itself.
        from fusion_copy_files import FIELDS
        source=Path(recovered['path']);stamp=source.stat()
        with db() as c:
            raw=dict(c.execute('SELECT * FROM afiles WHERE id=?',(ids['recover.bmp'],)).fetchone())
        copy_request=dict(origin=ORIGIN,scope='copy',library='one',action='copy',operation_id=str(uuid.uuid4()),
            file_path=str(source),target_path=declared_target,target_folder_id=folder,policy='keep_both',
            resources=[dict(source=str(source),suffix='.bmp',metadata={key:raw[key] for key in FIELDS},
                expected=dict(size=stamp.st_size,mtime_ns=stamp.st_mtime_ns,sha256=sha(source)))])
        copied=worker(copy_request);new_id=copied['file_id']
        assert new_id!=ids['recover.bmp'] and Path(copied['path']).read_bytes()==source.read_bytes()
        register(copied['path']);call(cfg,'semantic_fixture_scan',dict(library='one'));worker(copy_request)
        duplicate=record(new_id)
        assert duplicate['incarnation']!=recovered['incarnation'] and duplicate['embeds'] is None
        source_object=call(cfg,'discovery_fixture_identity',dict(path=str(source)))
        copy_object=call(cfg,'discovery_fixture_identity',dict(path=duplicate['path']))
        assert source_object['inode']!=copy_object['inode']
        # A newly copied row may initially have only the journal's legacy
        # inode. A subsequent external rename must reconcile that exact object
        # and establish its full persisted identity, without adding a row.
        renamed_copy=target/'copied-later.bmp'
        Path(duplicate['path']).rename(renamed_copy);register(renamed_copy)
        duplicate=record(new_id)
        assert duplicate['name']=='copied-later.bmp' and duplicate['identity'] is not None
        assert duplicate['identity'][:2]!=recovered['identity'][:2]
        retained(ids['recover.bmp'])
        assert count()==initial+2
        passed('A journal copy and its later external rename retain one new identity, distinct from the unchanged source; discovery persists its full identity')

        container=upload/'container';container.mkdir()
        Image.new('RGB',(64,48),'cyan').save(container/'anchor.bmp');register(container/'anchor.bmp')
        with db() as c:
            parent=c.execute("SELECT folder_id FROM afiles WHERE name='anchor.bmp'").fetchone()[0]
            declared_parent=c.execute('SELECT path FROM afolders WHERE id=?',(parent,)).fetchone()[0]
        folder_request=dict(origin=ORIGIN,scope='folder',library='one',action='move',operation_id=str(uuid.uuid4()),
            folder_path=declared_target,folder_id=folder,target_path=declared_parent,target_folder_id=parent,
            target_album_id=album,policy='keep_both')
        worker(folder_request);moved=retained(ids['move.bmp'])
        register(moved['path']);call(cfg,'semantic_fixture_scan',dict(library='one'));worker(folder_request)
        assert Path(moved['path']).parent==container/'target' and moved['folder']==folder
        assert record(new_id)['incarnation']==duplicate['incarnation'] and count()==initial+3
        passed('A directory journal move keeps native folder/photo identity across later registration and repeated replay')

        changed=Path(renamed['path']);stamp=changed.stat()
        Image.new('RGB',(64,48),'purple').save(changed)
        os.utime(changed,ns=(stamp.st_atime_ns,stamp.st_mtime_ns))
        call(cfg,'semantic_fixture_scan',dict(library='one'))
        refreshed=record(ids['rename.bmp'])
        assert refreshed['id']==ids['rename.bmp'] and refreshed['incarnation']==original[ids['rename.bmp']]['incarnation']
        assert refreshed['favorite']==1 and refreshed['embeds'] is None and refreshed['identity'][2]==sha(changed)
        passed('A same-stat content refresh after a journal rename invalidates the old vector and publishes the new digest')
        report=dict(passed=True,checks=checks,nativeVersion=status['version'],actualNativeScanAndRegistration=True,
            actualBundledPython=True,actualChildExitCount=1,actualChildExitCode=77,actualOnnxEncodes=1,
            vectorReusedAsPreservationSentinel=True,nativeBinarySha256=sha(binary),personalWrites=False,
            copyMetadataFromDecodedNativeRow=True,nativeCopyPrepareCommand=False,
            http=False,gui=False,physicalPhone=False,scope=__doc__)
        (home/'report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
        print('COMPLETE',len(checks),'native/journal interaction checks; report',home/'report.json',flush=True)
    finally:
        (native/'native.stop').touch()
        try:process.wait(timeout=30)
        except subprocess.TimeoutExpired:process.kill();process.wait(timeout=10)
        log.close()


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--binary',type=Path,required=True)
    parser.add_argument('--native-project',type=Path,default=ROOT,help='Explicit matching native build project; generated data stays under its work/')
    args=parser.parse_args()
    main(args.binary.resolve(),args.native_project.resolve())
