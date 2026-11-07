"""Native-scanned media + actual bundled worker + authenticated frozen HTTP.

Held generated test-native-copy fixture only. No Tauri window IPC, physical
phone or power-loss claim. Controlled HTTP edits are real, not mock responses.
"""
from pathlib import Path
import hashlib,json,os,subprocess,sys,time,uuid
R=Path(__file__).resolve().parents[1];W=R/'work/integration-phase36'
def read(p):return json.loads(Path(p).read_text(encoding='utf-8-sig'))
def sha(p):
    with Path(p).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def wait(fn,label,seconds=120):
    until=time.monotonic()+seconds
    while time.monotonic()<until:
        value=fn()
        if value:return value
        time.sleep(.15)
    raise AssertionError('Timed out '+label)

if '--worker' in sys.argv:
    # Admit only the candidate's plain adapters, not its other Python runtime.
    import importlib.abc,importlib.util
    adapters=R/'src-tauri/resources/librephotos'
    class Finder(importlib.abc.MetaPathFinder):
        def find_spec(self,name,path=None,target=None):
            p=adapters/(name+'.py')
            if name.startswith('fusion_') and '.' not in name and p.is_file():return importlib.util.spec_from_file_location(name,p)
    sys.meta_path.insert(0,Finder())
    from fusion_catalog import Catalog
    from fusion_local_files import perform,enqueue
    from fusion_file_coord import exclusive
    data=read(sys.argv[2]);cat=Catalog(data['config']);control=Path(data['control']);request=data['request'];stage=data['stage']
    def checkpoint(point):
        if point!=stage:return
        control.with_suffix('.ready').write_text(point)
        def released():return control.read_text() if control.exists() else None
        command=wait(released,'parent releases actual worker',180)
        if command=='exit77':os._exit(77)
    try:
        if stage=='queued':
            db=next(l['database'] for l in cat.config['libraries'] if l['id']=='one')
            with exclusive(db,wait_seconds=10):enqueue(cat,request);checkpoint('queued')
        value=perform(cat,request,checkpoint if stage!='queued' else None);print(json.dumps(dict(ok=True,value=value)))
    except Exception as error:print(json.dumps(dict(ok=False,error=str(error),code=getattr(error,'code',None))))
    sys.exit(0)

import requests
from PIL import Image
sys.path.insert(0,str(R/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_native import call
import fusion_folder_io as trees
q=read(W/'qa-private.json');prior=read(W/'native-copy-report.json');assert q['work']==prior['work'];cfg=read(q['manifest']);cat=Catalog(cfg)
root=Path(cfg['libraries'][0]['uploadPath']);native=root.parents[1];assert native.resolve().is_relative_to((R/'work/integration-phase17').resolve())
python=R/'src-tauri/resources/mobile/python/python.exe';script=R/'src-tauri/resources/librephotos/fusion_local_files.py'
phone=requests.Session();phone.trust_env=False;login=phone.post(q['url']+'/api/auth/token/obtain/',json=q['account'],timeout=30);login.raise_for_status();phone.headers['Authorization']='Bearer '+login.json()['access']
checks=[];children=[]
def passed(label):checks.append(label);print('PASS',label,flush=True)
def worker(request):
    result=subprocess.run([str(python),'-B',str(script)],input=json.dumps(dict(config=cfg,request=request)).encode(),capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW)
    assert result.returncode==0,result.stderr[-1400:];reply=json.loads(result.stdout);assert reply['ok'],reply;return reply['value']
def state(request):
    with cat.db('one') as c:return dict(c.execute('SELECT * FROM fusion_file_operations WHERE operation_id=?',('desktop-folder-'+request['operation_id'],)).fetchone())
def api(method,path,**kwargs):
    response=phone.request(method,q['url']+path,timeout=30,**kwargs);response.raise_for_status();return response.json() if response.content else None
def photo(id):return cat.photos({'libraries':'["one"]'},only_id=id)[0]
def setup():
    suffix=uuid.uuid4().hex[:8];source=root/('并发源-'+suffix);target=root/('并发目标-'+suffix);source.mkdir();target.mkdir();old=target/source.name;old.mkdir()
    with cat.db('one',True) as c:
        album=c.execute('SELECT album_id FROM afolders WHERE path=?',(str(root),)).fetchone()[0]
        ids={str(p):c.execute('INSERT INTO afolders(album_id,name,path) VALUES(?,?,?)',(album,p.name,str(p))).lastrowid for p in [source,target,old]}
    inputs=native/('folder-conflict-input-'+suffix);inputs.mkdir();retained=Path(read(R/'work/integration-phase17/upload-media-reproduction.json')['fixture'])/'upload'
    for name in ['Apple-Live.JPG','Apple-Live.MOV']:(inputs/name).write_bytes((retained/name).read_bytes())
    (inputs/'Apple-Live.AAE').write_bytes(b'generated edit sidecar');(inputs/'Apple-Live.JPG.XMP').write_bytes(b'generated XMP')
    (source/'Empty').mkdir();(source/'unknown.bin').write_bytes(b'unindexed file survives move')
    live=worker(call(cfg,'copy_prepare',dict(source=str(inputs/'Apple-Live.JPG'),target=str(source),folder=ids[str(source)],operation='import',policy='keep_both')))
    asset=inputs/'旧目标.JPG';Image.new('RGB',(341,251),'purple').save(asset)
    destination=worker(call(cfg,'copy_prepare',dict(source=str(asset),target=str(old),folder=ids[str(old)],operation='import',policy='keep_both')))
    spec=call(cfg,'folder_operation_prepare',dict(scope='folder',action='move',folder_path=str(source),folder_id=ids[str(source)],target_path=str(target),target_folder_id=ids[str(target)],target_album_id=album,policy='replace'))
    return dict(source=source,target=target,old=old,source_tree=trees.inventory(source),target_tree=trees.inventory(old),live=live,destination=destination,spec=spec,album=album,inputs=inputs)
def caption(p,text):api('POST','/api/photosedit/savecaption/',json=dict(image_hash=p['image_hash'],caption=text))
def hold(v,stage):
    home=W/('http-folder-'+uuid.uuid4().hex[:8]);home.mkdir();control=home/'release.txt';manifest=home/'input.json';manifest.write_text(json.dumps(dict(config=cfg,request=v['spec'],stage=stage,control=str(control.resolve()))))
    output=(home/'worker.log').open('wb');process=subprocess.Popen([str(python),'-B',str(Path(__file__).resolve()),'--worker',str(manifest.resolve())],stdout=output,stderr=subprocess.STDOUT,env={**os.environ,'PYTHONIOENCODING':'utf-8'},creationflags=subprocess.CREATE_NO_WINDOW)
    def ready():
        if process.poll() is not None:raise AssertionError((home/'worker.log').read_text(errors='replace'))
        return control.with_suffix('.ready').exists()
    wait(ready,'actual worker '+stage);children.append((process,control,output));return process,control,output,home
def release(handle,command='continue'):
    process,control,output,home=handle;control.write_text(command);process.wait(timeout=90);output.close();children.remove((process,control,output))
    if command=='exit77':assert process.returncode==77;return None
    assert process.returncode==0;return read_lines(home/'worker.log')
def read_lines(path):
    text=path.read_text(encoding='utf-8',errors='replace');return json.loads(text.strip().splitlines()[-1])

try:
    for stage in ['queued','prepared']:
        v=setup();p=photo(v['destination']['file_id']);handle=hold(v,stage);caption(p,'手机并发说明-'+stage);result=release(handle)
        assert not result['ok'] and state(v['spec'])['phase']=='failed' and trees.matches(v['source'],v['source_tree']) and trees.matches(v['old'],v['target_tree'])
        assert api('GET','/api/photos/'+p['uuid']+'/')['search_captions']=='手机并发说明-'+stage
        passed('Actual phone caption at '+stage+' rejects native-bound replacement, restores complete folders and preserves the original target ID/new caption')
    v=setup();v['spec']=call(cfg,'folder_copy_prepare',dict(source=str(v['source']),target=str(v['target']),album=v['album'],policy='replace'));p=photo(v['destination']['file_id']);handle=hold(v,'prepared');caption(p,'copy target edited on phone');result=release(handle)
    assert not result['ok'] and trees.matches(v['source'],v['source_tree']) and trees.matches(v['old'],v['target_tree']) and api('GET','/api/photos/'+p['uuid']+'/')['search_captions']=='copy target edited on phone'
    passed('Actual Rust folder-copy metadata plus bundled worker also rejects a newer phone target edit without losing either Live family')
    v=setup();p=photo(v['live']['file_id']);handle=hold(v,'prepared');caption(p,'source edit travels with native ID');result=release(handle);assert result['ok'] and trees.matches(v['old'],v['source_tree']) and not v['source'].exists()
    detail=api('GET','/api/photos/'+p['uuid']+'/');assert detail['search_captions']=='source edit travels with native ID' and detail['embedded_media']
    with cat.db('one') as c:movie=c.execute('SELECT name FROM afiles WHERE id=(SELECT live_photo_video_id FROM afiles WHERE id=?)',(p['id'],)).fetchone()[0]
    original=(v['old']/movie).read_bytes();response=phone.get(q['url']+'/media/embedded_media/'+detail['embedded_media'][0]['id'],headers={'Range':'bytes=0-63'},timeout=30);assert response.status_code==206 and response.content==original[:64]
    passed('A real phone source-caption edit survives successful native-ID-preserving folder replacement; Live detail and exact206 video bytes still agree')
    v=setup();p=photo(v['live']['file_id']);handle=hold(v,'prepared');restart_id=str(uuid.uuid4());(W/'native-restart.request').write_text(json.dumps(dict(id=restart_id)))
    def restarted():
        result=W/'native-restart-result.json'
        return read(result) if result.exists() and read(result)['id']==restart_id else None
    restarted_value=wait(restarted,'actual native and HTTP restart while old worker holds lock',180);assert restarted_value['passed'] and state(v['spec'])['phase']=='prepared'
    q=read(W/'qa-private.json');cfg=read(q['manifest']);cat=Catalog(cfg);release(handle,'exit77')
    wait(lambda:state(v['spec'])['phase']=='done','new HTTP process recovers original prepared receipt');assert trees.matches(v['old'],v['source_tree'])
    assert api('GET','/api/photos/'+p['uuid']+'/')['embedded_media']
    with cat.db('one') as c:assert c.execute('SELECT count(*) FROM fusion_file_operations WHERE operation_id=?',('desktop-folder-'+v['spec']['operation_id'],)).fetchone()[0]==1
    passed('Actual native/HTTP restart followed by old bundled-worker process exit recovers the same prepared version3 receipt, phone token, native photo IDs and Live resources')
    denied=phone.post(q['url']+'/api/file-operations/',json=dict(operation_id='denied-folder-'+uuid.uuid4().hex,scope='folder',native=v['spec']),timeout=30);assert denied.status_code in (400,403)
    passed('Phone requests cannot inject private desktop directory plans or bypass the original granted file-operation parser')
    report=dict(passed=True,checks=checks,nativeBinary=prior['nativeBinary'],nativeBinarySha256=prior['nativeBinarySha256'],actualNativeMetadata=True,actualBundledPython=True,actualAuthenticatedHttp=True,actualPostRestartChildExit=1,actualNativeAndHttpRestart=True,nativeWindowIpc=False,physicalPhone=False,personalWrites=False,scope=__doc__)
    (W/'native-folder-conflict-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8');print('COMPLETE',len(checks),'real native/HTTP folder conflict checks',flush=True)
finally:
    for process,control,output in children:
        if process.poll() is None:control.write_text('continue');process.wait(timeout=90)
        output.close()
