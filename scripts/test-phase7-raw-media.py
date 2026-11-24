"""Phase 7: public Canon CR2 and Nikon NEF through the real native media service.

Copies the supplied public RAW bytes into a generated upload tree, runs the
actual Rust/LibRaw index and preview calls through the authenticated fixture,
and records dimensions/orientation/time/preview bytes without touching the
original samples. No GUI, physical phone, or all-camera-format claim.
"""
from pathlib import Path
import hashlib,json,os,secrets,subprocess,time,uuid
from PIL import Image
R=Path(__file__).resolve().parents[1]
W=R/'work/phase7'
DATA=R/'work/handoff-input/phase7/RAW-DATASET.json'
sys_path=R/'deployment/librephotos'
import sys
sys.path.insert(0,str(sys_path))
from fusion_catalog import Catalog
from fusion_native import NativeUnavailable
import fusion_media_jobs

def read(path): return json.loads(Path(path).read_text(encoding='utf-8-sig'))
def sha(path): return hashlib.sha256(Path(path).read_bytes()).hexdigest()
def wait_ready(path, process, seconds=180):
    end=time.monotonic()+seconds
    while time.monotonic()<end:
        if process.poll() is not None:
            raise AssertionError('native fixture exited before ready')
        try:return read(path)
        except (FileNotFoundError,json.JSONDecodeError):time.sleep(.2)
    raise AssertionError('native fixture did not publish ready manifest')

def main(binary):
    dataset=read(DATA); samples=dataset['samples']
    assert len(samples)==2
    for sample in samples:
        source=R/sample['path'];assert source.is_file(),sample['path']
        assert source.stat().st_size==sample['bytes']
        assert sha(source)==sample['sha256'],sample['id']
    home=W/('raw-native-'+uuid.uuid4().hex[:8]); native=home/'native'; native.mkdir(parents=True)
    spec=home/'native-spec.json';spec.write_text(json.dumps({'work':str(native.resolve())}),encoding='utf-8')
    env={**os.environ,'FUSION_MEDIA_FIXTURE':str(spec.resolve()),'PATH':str(binary.parent.parent)+os.pathsep+os.environ['PATH']}
    log=(home/'native.log').open('wb'); process=None; checks=[]; rows=[]
    def passed(text):checks.append(text);print('PASS '+text,flush=True)
    try:
        ready_path=native/'native-ready-private.json'
        process=subprocess.Popen([str(binary),'t_cloud::media_fixture::shared_media_native_fixture_service','--exact','--ignored','--nocapture','--test-threads=1'],cwd=R/'src-tauri',env=env,stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
        ready=wait_ready(ready_path,process)
        for lib in ready['libraries']:
            lib['database']=lib['database'].removeprefix('\\\\?\\')
        upload=native/'one'/'upload'; upload.mkdir(parents=True,exist_ok=True)
        cfg={'secret':secrets.token_hex(32),'statePath':str(home/'host.db'),'currentLibrary':'one','enabled':True,'host':'127.0.0.1','cachePath':ready['cachePath'],'libraries':ready['libraries'],'nativeBridge':ready['nativeBridge'],'ownerScan':str(native/'one'),'ownerUpload':str(upload),'ffmpeg':str(R/'src-tauri/resources/ffmpeg/ffmpeg-x86_64-pc-windows-msvc.exe')}
        cat=Catalog(cfg)
        for sample in samples:
            name=Path(sample['path']).name
            target=upload/name;target.write_bytes((R/sample['path']).read_bytes())
            before=sha(target)
            created=cat.import_uploads('one');assert created, name
            photo=next(p for p in cat.photos() if p['name']==name)
            job=fusion_media_jobs.enqueue(cat,'one',1,[photo['id']]);
            assert job
            while fusion_media_jobs.step(cat):pass
            current=next(p for p in cat.photos() if p['id']==photo['id'])
            with cat.state() as c:
                state=c.execute("SELECT state,errors FROM analysis_jobs WHERE kind='media_metadata' ORDER BY id DESC LIMIT 1").fetchone()
            assert tuple(state)==('done','[]'),(name,tuple(state))
            assert current['file_type']==3 and current['width']>0 and current['height']>0
            preview=fusion_media_jobs.preview(cat,current)
            assert preview and sha(target)==before
            with Image.open(__import__('io').BytesIO(preview)) as image:
                image.load(); dimensions=[image.width,image.height]
            with cat.db('one') as c:
                raw=c.execute('SELECT e_orientation,e_date_time,taken_date,format_label FROM afiles WHERE id=?',(current['id'],)).fetchone()
            rows.append({'id':sample['id'],'name':name,'make':sample['make'],'model':sample['model'],'sha256':before,'nativeDimensions':[current['width'],current['height']],'orientation':raw['e_orientation'],'eDateTime':raw['e_date_time'],'takenDate':raw['taken_date'],'formatLabel':raw['format_label'],'previewBytes':len(preview),'previewDimensions':dimensions})
            passed(f"Actual native LibRaw metadata and decoded preview succeeded for {sample['make']} {sample['model']} ({name})")
            # A changed same-size copy is rejected by the source fingerprint guard;
            # restore the original generated copy and verify it remains byte exact.
            original=target.read_bytes();stamp=target.stat().st_mtime_ns
            altered=bytearray(original);altered[-1]^=1;target.write_bytes(altered);os.utime(target,ns=(stamp+2_000_000_000,stamp+2_000_000_000))
            try:
                try:
                    fusion_media_jobs.preview(cat,current)
                    raise AssertionError('changed RAW unexpectedly accepted')
                except (NativeUnavailable,ValueError):pass
            finally:
                target.write_bytes(original);os.utime(target,ns=(stamp,stamp))
            assert sha(target)==before
            passed(f"Source identity guard rejected a same-size RAW mutation and preserved original bytes for {name}")
        (W/'raw-native-report.json').write_text(json.dumps({'passed':True,'samples':rows,'checks':checks,'actualNativeLibRaw':True,'nativeBinary':str(binary),'nativeBinarySha256':sha(binary),'originalBytesPreserved':True,'nativeWindowIpc':False,'physicalPhone':False,'scope':'Two supplied public camera RAW samples through the real Rust/LibRaw parser and preview path; not all RAW/HEIC formats or GUI/device acceptance.'},indent=2,ensure_ascii=False)+'\n',encoding='utf-8')
        print('COMPLETE '+str(len(checks))+' RAW checks',flush=True)
    finally:
        if process is not None and process.poll() is None:
            (native/'native.stop').write_text('stop',encoding='utf-8')
            try:process.wait(timeout=30)
            except subprocess.TimeoutExpired:process.terminate();process.wait(timeout=10)
        log.close()

if __name__=='__main__':
    import argparse
    parser=argparse.ArgumentParser();parser.add_argument('binary',type=Path);main(parser.parse_args().binary.resolve())
