"""Bounded current frozen-service/mobile/browser/journal integration, generated only."""
from pathlib import Path
import hashlib,importlib.util,json,os,secrets,sqlite3,subprocess,sys,time,uuid
from PIL import Image
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_catalog import Catalog
spec=importlib.util.spec_from_file_location('host',ROOT/'scripts/test-desktop-host.py');host=importlib.util.module_from_spec(spec);spec.loader.exec_module(host)

def main(contract):
    work=ROOT/'work/phase7/service-ui'/uuid.uuid4().hex[:8];work.mkdir(parents=True)
    qa_file=work/'host-qa-private.json';host_log=(work/'host.log').open('wb')
    process=subprocess.Popen([sys.executable,'scripts/test-desktop-host.py','--qa-file',str(qa_file)],cwd=ROOT,stdout=host_log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
    qa=None
    try:
        end=time.monotonic()+150
        while time.monotonic()<end:
            if process.poll() is not None:raise AssertionError('Generated service failed; see '+str(work/'host.log'))
            if qa_file.exists():
                try:qa=json.loads(qa_file.read_text(encoding='utf-8'));break
                except json.JSONDecodeError:pass
            time.sleep(.2)
        assert qa,'Timed out preparing actual service'
        manifest=Path(qa['manifest']);cfg=json.loads(manifest.read_text(encoding='utf-8'));cfg['enabled']=True;manifest.write_text(json.dumps(cfg),encoding='utf-8')
        desktop=host.smoke.Api(qa['url']);desktop.session.trust_env=False;desktop.session.headers['X-Photo-Fusion-Desktop']=qa['nonce']
        phone=host.smoke.Api(qa['url']);phone.session.trust_env=False
        tokens=phone.json('POST','/api/auth/token/obtain/',json=qa['account']);phone.authenticate(tokens['access'])
        user=phone.json('GET',f'/api/user/{qa["shapes"]["user"]["id"]}/');cat=Catalog(cfg)
        original=next(p for p in cat.photos({'libraries':'["one"]'}) if p['id']==1);source=Path(original['path']).parent
        baseline={p['id']:dict(hash=hashlib.sha256(Path(p['path']).read_bytes()).hexdigest(),path=p['path']) for p in cat.photos()}
        video=source/'phase7-codec.mp4'
        subprocess.run([cfg['ffmpeg'],'-v','error','-f','lavfi','-i','testsrc=size=160x120:rate=12','-t','5','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart',str(video)],check=True,capture_output=True,timeout=30,creationflags=subprocess.CREATE_NO_WINDOW)
        jpeg=work/'generated.jpg';Image.new('RGB',(160,120),'orange').save(jpeg)
        motion=source/'phase7-motion.jpg';motion.write_bytes(jpeg.read_bytes()+video.read_bytes())
        with cat.db('one',True) as connection:
            columns={r[1] for r in connection.execute('PRAGMA table_info(afiles)')}
            if 'motion_photo_offset' not in columns:connection.execute('ALTER TABLE afiles ADD COLUMN motion_photo_offset INTEGER')
            for path,kind in [(video,2),(motion,1)]:
                connection.execute('INSERT INTO afiles(folder_id,name,size,file_type,width,height,taken_date,created_at,modified_at,duration) VALUES(1,?,?,?,160,120,1700000000,1700000000,1700000000,5000)',(path.name,path.stat().st_size,kind))
            connection.execute("UPDATE afiles SET motion_photo_offset=?,media_subtype='motion_photo' WHERE name=?",(jpeg.stat().st_size,motion.name))
        photos=cat.photos({'libraries':'["one"]'});by_name={p['name']:p for p in photos}
        assert Path(by_name[video.name]['path']).samefile(video) and Path(by_name[motion.name]['path']).samefile(motion)
        upload_qa=work/'upload-qa-private.json';upload_qa.write_text(json.dumps(dict(url=qa['url'],token=tokens['access'],userId=user['id'],work=str(work),jpeg=str(jpeg))),encoding='utf-8')
        env={**os.environ,'PHOTO_FUSION_UPLOAD_QA':str(upload_qa)}
        node='C:/Program Files/nodejs/node.exe';npm='C:/Program Files/nodejs/node_modules/npm/bin/npm-cli.js'
        with (work/'mobile.log').open('wb') as log:
            child=subprocess.run([node,npm,'--prefix','mobile-client','run','test','--workspace=mobile','--','--runInBand','src/sync/upload/__tests__/phase7-production.integration.test.ts'],cwd=ROOT,env=env,stdout=log,stderr=subprocess.STDOUT,timeout=120,creationflags=subprocess.CREATE_NO_WINDOW)
        assert child.returncode==0,'Actual mobile upload failed; see '+str(work/'mobile.log')
        ui_qa=work/'browser-qa-private.json';ui_qa.write_text(json.dumps(dict(url=qa['url'],nonce=qa['nonce'],userId=qa['shapes']['owner']['id'],work=str(work),contract=str(contract),video=by_name[video.name]['image_hash'],motion=by_name[motion.name]['image_hash'],rename=original['image_hash'],renamePhotoId=original['uuid'])),encoding='utf-8')
        with (work/'browser.log').open('wb') as log:
            child=subprocess.run([node,'scripts/test-phase7-service-ui.mjs'],cwd=ROOT,env={**os.environ,'PHOTO_FUSION_SERVICE_QA':str(ui_qa)},stdout=log,stderr=subprocess.STDOUT,timeout=150,creationflags=subprocess.CREATE_NO_WINDOW)
        assert child.returncode==0,'Actual browser/service failed; see '+str(work/'browser.log')
        for photo in cat.photos():
            if photo['id'] in baseline:assert hashlib.sha256(Path(photo['path']).read_bytes()).hexdigest()==baseline[photo['id']]['hash']
        assert not Path(original['path']).exists() and (source/'phase7-reviewed-rename.jpg').is_file()
        upload=json.loads((work/'upload-result.json').read_text())
        matches=[p for p in cat.photos() if Path(p['path']).stat().st_size==upload['uploadedBytes'] and hashlib.md5(Path(p['path']).read_bytes()).hexdigest()==upload['md5']]
        assert len(matches)==1
        assert phone.json('GET','/api/photos/'+upload['imageHash']+'/')['id']==matches[0]['uuid']
        upload['canonicalPhotoUuid']=matches[0]['uuid']
        account={**qa['account'],'enabled':False};desktop.json('POST','/api/fusion/accounts/',json=account)
        assert phone.request('GET','/api/sync/photos/').status_code==401
        report=dict(passed=True,work=str(work.relative_to(ROOT)),actualFrozenHttp=True,actualMobileModule=True,browser=json.loads((work/'browser-report.json').read_text(encoding='utf-8')),upload=upload,originalHashesPreserved=True,uploadCatalogRows=1,revokedTokenRejected=True,
            scope='Generated same-volume catalogs/files; actual SFC/Rust routes/frozen HTTP/Python journal, Node mobile file/transport adapters; not full native IPC/device/background or cross-volume acceptance.')
        (ROOT/'work/phase7/service-ui-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8');print(json.dumps({'passed':True,'browserChecks':len(report['browser']['checks']),'actualMobileProductionHttp':True,'work':str(work.relative_to(ROOT))}),flush=True)
    finally:
        if qa:(Path(qa['work'])/'stop').write_text('stop')
        try:process.wait(timeout=20)
        except subprocess.TimeoutExpired:
            subprocess.run(['taskkill','/PID',str(process.pid),'/T','/F'],capture_output=True,check=False);process.wait(timeout=10)
        host_log.close()

if __name__=='__main__':
    import argparse
    p=argparse.ArgumentParser();p.add_argument('--contract',type=Path,required=True);main(p.parse_args().contract.resolve())
