"""Actual loopback SMB share withdrawal and journal recovery on generated data.

Requires an explicitly prepared, temporary share and existing PowerShell/SMB
services. Never changes a service, firewall, credentials or unrelated share.
This is controlled share withdrawal, not a physical network/power-loss test.
"""
from pathlib import Path
import argparse, hashlib, importlib.util, json, os, sqlite3, subprocess, sys, time, uuid

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_local_files import ORIGIN, perform
from fusion_file_execution import marker_path
import fusion_file_io as files
import fusion_folder_io as trees


def child(manifest):
    data=json.loads(Path(manifest).read_text(encoding='utf-8'))
    bindings={}
    for name in ('fusion_file_io','fusion_folder_io','fusion_local_files'):
        path=Path(sys.modules[name].__file__)
        bindings[name]=hashlib.sha256(path.read_bytes()).hexdigest()
    print('SMB_CHILD_BINDING='+json.dumps(dict(python=sys.version,sqlite=sqlite3.sqlite_version,modules=bindings)),flush=True)
    fired=False
    def checkpoint(stage):
        nonlocal fired
        if stage!=data['stop'] or fired:return
        fired=True
        Path(data['paused']).write_text(stage,encoding='utf-8')
        if data['processExit']:os._exit(77)
        deadline=time.monotonic()+45
        while not Path(data['proceed']).exists():
            if time.monotonic()>deadline:raise TimeoutError('SMB controller did not release the generated child')
            time.sleep(.05)
    try:
        value=perform(Catalog(data['config']),data['request'],checkpoint)
        result=dict(done=True,state=value['task']['state'])
    except Exception as error:
        result=dict(done=False,errorType=type(error).__name__,code=getattr(error,'code',None))
    print(json.dumps(result),flush=True)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--share-manifest',type=Path,required=True)
    parser.add_argument('--powershell',type=Path,required=True)
    parser.add_argument('--phase',default='integration-phase101')
    parser.add_argument('--child',type=Path)
    args=parser.parse_args()
    if args.child:
        child(args.child);return
    from fusion_test_paths import test_phase_root
    if os.name!='nt':raise ValueError('Actual Windows SMB required')
    manifest=args.share_manifest.resolve(strict=True)
    if not manifest.is_relative_to((ROOT/'work').resolve()) or manifest.is_symlink():
        raise ValueError('Use an explicit generated share manifest under project work')
    share=json.loads(manifest.read_text(encoding='utf-8-sig'))
    assert share['generatedOnly'] and share['created']
    assert share['uncRoot']=='\\\\localhost\\'+share['shareName']
    controller=ROOT/'scripts/smb-test-share.ps1'
    events=[]
    def control(action):
        result=subprocess.run([str(args.powershell),'-NoLogo','-NoProfile','-File',str(controller),
                               '-Action',action,'-ManifestPath',str(manifest)],
                              capture_output=True,timeout=40)
        if result.returncode:raise RuntimeError('SMB controller failed: '+result.stderr.decode('utf-8',errors='replace')[-1800:])
        event=json.loads(result.stdout);events.append(event);return event
    status=control('Status')
    assert status['active'] and status['uncReachable'] and status['connections']
    assert all(str(c['Dialect']).startswith('3.') for c in status['connections'])
    previous=os.environ.get('FUSION_TEST_PHASE')
    try:
        os.environ['FUSION_TEST_PHASE']=args.phase
        work=test_phase_root(ROOT,'integration-phase101')
    finally:
        if previous is None:os.environ.pop('FUSION_TEST_PHASE',None)
        else:os.environ['FUSION_TEST_PHASE']=previous
    if work.exists():raise ValueError('Choose a fresh phase to preserve previous evidence')
    work.mkdir()
    loader=importlib.util.spec_from_file_location('fixture',ROOT/'scripts/test-desktop-host.py')
    fixture=importlib.util.module_from_spec(loader);loader.loader.exec_module(fixture)
    loader=importlib.util.spec_from_file_location('cross',ROOT/'scripts/test-cross-volume-acceptance.py')
    cross=importlib.util.module_from_spec(loader);loader.loader.exec_module(cross)
    bundled=ROOT/'src-tauri/resources/mobile/python/python.exe'
    worker=ROOT/'src-tauri/resources/librephotos/fusion_local_files.py'
    frozen=ROOT/'src-tauri/resources/librephotos/librephotos.exe'
    inputs=sorted((ROOT/'deployment/librephotos').glob('*.py'))+[controller,Path(__file__),bundled,frozen,ROOT/'src-tauri/src/t_sqlite.rs']
    def sha(path):
        with path.open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()
    bound={str(p.relative_to(ROOT)).replace('\\','/'):sha(p) for p in inputs}
    cases=[
        ('file-partial','file','copy_created:0',{}),
        ('file-published','file','moved:0',{}),
        ('file-committed','file','committed',{}),
        ('file-cancel','file','copied:0',dict(cancel=True)),
        ('file-foreign','file','moved:0',dict(foreign=True)),
        ('folder-partial','folder','copy_created:0',{}),
        ('folder-published','folder','published',{}),
        ('folder-committed','folder','committed',{}),
        ('folder-cancel','folder','copy_created:0',dict(cancel=True)),
        ('folder-foreign','folder','published',dict(foreign=True)),
        ('frozen-file-partial','file','copy_created:0',dict(frozen=True)),
        ('file-process-exit','file','moved:0',dict(processExit=True)),
        ('folder-process-exit','folder','published',dict(processExit=True)),
        ('reverse-file-committed','file','committed',dict(reverse=True)),
        ('reverse-folder-committed','folder','committed',dict(reverse=True)),
        ('remote-delete-committed','file','committed',dict(reverse=True,delete=True)),
    ]
    report=dict(passed=False,generatedOnly=True,actualSMB=True,loopback=True,physicalNetworkFailure=False,
                actualShareWithdrawal=True,credentialsRead=False,serverSettingsChanged=False,
                phase=args.phase,sourceHashes=bound,connectionProof=status,cases=[],events=events)
    report_path=work/'smb-disconnect-report.json'
    def backing(path):
        text=str(path);prefix=share['uncRoot']
        return Path(share['localRoot'])/text[len(prefix):].lstrip('\\/') if text.casefold().startswith((prefix+'\\').casefold()) else Path(path)
    def row(cat):
        with cat.db('one') as c:
            rows=c.execute('SELECT phase,plan,result,cancel_requested,error FROM fusion_file_operations').fetchall()
        assert len(rows)==1
        return dict(rows[0])
    def recover(config,env,home,label):
        response=subprocess.run([str(bundled),'-B',str(worker)],input=json.dumps(dict(config=config,recover=True)).encode(),
                                capture_output=True,timeout=60,env=env)
        (home/(label+'.log')).write_bytes(response.stdout+response.stderr)
        assert response.returncode==0
        return json.loads(response.stdout)
    try:
        for label,kind,stop,options in cases:
            home=work/(label+'-'+uuid.uuid4().hex[:6]);home.mkdir()
            source=home/'originals';source.mkdir();upload=home/'upload';upload.mkdir()
            db=home/'catalog.db';fixture.database(db,source,upload)
            remote=Path(share['uncRoot'])/home.name;remote.mkdir()
            config=dict(enabled=False,statePath=str(home/'host.db'),currentLibrary='one',cachePath=str(home/'cache'),
                        libraries=[dict(id='one',database=str(db),uploadPath=str(upload))])
            cat=Catalog(config)
            if options.get('reverse'):
                network_source=remote/'originals';network_source.mkdir()
                for path in list(source.iterdir()):
                    destination=network_source/path.name
                    destination.write_bytes(path.read_bytes());path.unlink()
                source=network_source
                with cat.db('one',True) as c:
                    c.execute('UPDATE albums SET path=? WHERE id=1',(str(source),))
                    c.execute('UPDATE afolders SET path=? WHERE id=1',(str(source),))
                target=home/'Target';target.mkdir()
            else:
                target=remote/'Target';target.mkdir()
            with cat.db('one',True) as c:
                c.execute("INSERT INTO albums(id,name,path,file_types,excluded_folders) VALUES(3,'Generated target',?,7,'[]')",(str(target),))
                c.execute("INSERT INTO afolders(id,album_id,name,path) VALUES(3,3,'Generated target',?)",(str(target),))
                c.execute('UPDATE afiles SET embeds=?,is_favorite=1 WHERE id=1',(b'generated stable vector',))
            request=dict(origin=ORIGIN,library='one',operation_id=str(uuid.uuid4()),action='delete' if options.get('delete') else 'move')
            if kind=='folder':
                folder=source/'Trip';folder.mkdir();(folder/'Empty').mkdir()
                (source/'fixture-0.jpg').rename(folder/'fixture-0.jpg')
                (folder/'fixture-0.JPG.XMP').write_bytes(b'generated sidecar')
                (folder/'unknown.txt').write_bytes(b'generated unindexed content')
                Path(str(folder)+':notes').write_bytes(b'generated directory stream')
                with cat.db('one',True) as c:
                    c.execute("INSERT INTO afolders(id,album_id,name,path) VALUES(4,1,'Trip',?)",(str(folder),))
                    c.execute('UPDATE afiles SET folder_id=4 WHERE id=1')
                source=folder
                request.update(scope='folder',folder_id=4,folder_path=str(source),target_folder_id=3,target_album_id=3,target_path=str(target),policy='keep_both')
            else:
                source=source/'fixture-0.jpg'
                request.update(file_id=1,file_path=str(source))
                if not options.get('delete'):request.update(target_folder_id=3,target_path=str(target),policy='keep_both')
            photo=source/'fixture-0.jpg' if kind=='folder' else source
            Path(str(photo)+':notes').write_bytes(b'generated photo stream exact')
            expected=trees.inventory(source) if kind=='folder' else files.fingerprint(source)
            destination=target/source.name
            base_others={str(p):files.fingerprint(p) for p in (source.parent if kind=='folder' else source.parent).glob('fixture-*.jpg') if p!=photo}
            data=dict(config=config,request=request,stop=stop,processExit=bool(options.get('processExit')),
                      paused=str(home/'paused'),proceed=str(home/'proceed'))
            input_path=home/'input.json';input_path.write_text(json.dumps(data),encoding='utf-8')
            env=cross.isolated_environment(home/'profile',bundled)
            if options.get('frozen'):
                env.update(DJANGO_SETTINGS_MODULE='fusion_settings',FUSION_SMB_INPUT=str(input_path),FUSION_SMB_SCRIPT=str(Path(__file__).resolve()),
                           FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',
                           FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
                code="import importlib.util,os;s=importlib.util.spec_from_file_location('smb_child',os.environ['FUSION_SMB_SCRIPT']);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);m.child(os.environ['FUSION_SMB_INPUT'])"
                command=[str(frozen),'--data-dir',str(home/'service-data'),'--photos',str(photo.parent),'manage','shell','-c',code]
                cwd=frozen.parent
            else:
                command=[str(bundled),'-B',str(Path(__file__).resolve()),'--share-manifest',str(manifest),'--powershell',str(args.powershell),'--child',str(input_path)]
                cwd=ROOT
            result=dict(label=label,kind=kind,checkpoint=stop,options=options,passed=False)
            report['cases'].append(result)
            with (home/'child.log').open('wb') as log:
                process=subprocess.Popen(command,env=env,cwd=cwd,stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
                try:
                    deadline=time.monotonic()+45
                    while not Path(data['paused']).exists():
                        if process.poll() is not None:raise AssertionError('Child ended before checkpoint: '+label)
                        if time.monotonic()>deadline:raise TimeoutError('Child did not reach checkpoint: '+label)
                        time.sleep(.05)
                    if options.get('processExit'):
                        assert process.wait(timeout=15)==77
                    control('Disable')
                    if options.get('cancel'):
                        with cat.db('one',True) as c:c.execute('UPDATE fusion_file_operations SET cancel_requested=1')
                    if not options.get('processExit'):
                        Path(data['proceed']).touch()
                        assert process.wait(timeout=55)==0
                    current=row(cat)
                    assert current['plan'],(label,current)
                    offline_reply=recover(config,env,home,'offline-recovery')
                    current=row(cat)
                    assert offline_reply['ok'] and offline_reply['value']==['needs_attention'],(label,offline_reply)
                    assert current['phase']=='needs_attention' and current['plan'] and marker_path(cat,'one').exists(),(label,current)
                    plan=json.loads(current['plan'])
                    if kind=='folder':
                        assert trees.matches(backing(source),expected) or trees.matches(backing(plan['destination']),expected,False)
                    else:
                        resource=plan['resources'][0]
                        assert any(files.matches(backing(resource.get(k) or source),expected,False)
                                   for k in ['source','temporary','parked','destination'])
                    result['offline']=dict(phase=current['phase'],planRetained=True,markerRetained=True,originalBytesPreserved=True,workerReply=offline_reply)
                    if options.get('foreign'):
                        foreign=backing(destination/'fixture-0.jpg' if kind=='folder' else destination)
                        foreign.write_bytes(b'generated external edit must survive')
                finally:
                    if process.poll() is None:
                        subprocess.run(['taskkill','/PID',str(process.pid),'/T','/F'],capture_output=True,check=False)
                        process.wait(timeout=20)
                    control('Enable')
            final_reply=recover(config,env,home,'online-recovery')
            assert final_reply['ok'],(label,final_reply)
            binding_lines=[line[len('SMB_CHILD_BINDING='):] for line in (home/'child.log').read_text(encoding='utf-8').splitlines() if line.startswith('SMB_CHILD_BINDING=')]
            assert len(binding_lines)==1
            binding=json.loads(binding_lines[0])
            assert binding['python'].startswith('3.11' if options.get('frozen') else '3.13'),binding
            assert all(digest==bound['deployment/librephotos/'+name+'.py'] for name,digest in binding['modules'].items())
            current=row(cat)
            expected_phase='needs_attention' if options.get('foreign') else 'cancelled' if options.get('cancel') else 'done'
            assert current['phase']==expected_phase,(label,current)
            if options.get('foreign'):
                assert foreign.read_bytes()==b'generated external edit must survive'
                assert trees.matches(source,expected) if kind=='folder' else files.matches(source,expected)
                assert marker_path(cat,'one').exists()
            elif options.get('cancel'):
                assert trees.matches(source,expected) if kind=='folder' else files.matches(source,expected)
                assert not destination.exists()
                assert not marker_path(cat,'one').exists()
            elif options.get('delete'):
                assert not source.exists() and not marker_path(cat,'one').exists()
                with cat.db('one') as c:assert c.execute('SELECT 1 FROM afiles WHERE id=1').fetchone() is None
            else:
                assert trees.matches(destination,expected,False) if kind=='folder' else files.matches(destination,expected,False)
                assert not source.exists() and not marker_path(cat,'one').exists()
                assert perform(cat,request)['task']['state']=='done'
            if expected_phase in ('done','cancelled'):
                assert not list(target.glob('.photofusion-*'))
                original_parent=source.parent
                assert not list(original_parent.glob('.photofusion-*'))
            for name,expected_other in base_others.items():assert files.matches(name,expected_other),name
            if not options.get('delete'):
                with cat.db('one') as c:
                    metadata=c.execute('SELECT embeds,is_favorite,comments FROM afiles WHERE id=1').fetchone()
                    assert metadata['embeds']==b'generated stable vector' and metadata['is_favorite']==1 and metadata['comments']=='fixture'
                    assert c.execute('SELECT COUNT(*) FROM afile_tags WHERE file_id=1').fetchone()[0]==1
                    assert c.execute('SELECT COUNT(*) FROM acollections_files WHERE file_id=1').fetchone()[0]==1
            result.update(passed=True,finalPhase=expected_phase,oneReceipt=True,metadataPreserved=not options.get('delete'),
                          deletionCommitted=bool(options.get('delete')),childBinding=binding,
                          privateCopiesCleaned=expected_phase in ('done','cancelled'),childInterpreter='frozen Python 3.11' if options.get('frozen') else 'bundled Python 3.13')
            print(json.dumps(dict(passed=True,case=label,finalPhase=expected_phase)),flush=True)
        assert all(sha(ROOT/name)==digest for name,digest in bound.items())
        report['passed']=True
    finally:
        control('Enable')
        report['events']=events
        report_path.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(dict(passed=True,cases=len(report['cases']),report=str(report_path))),flush=True)


if __name__=='__main__':main()
