"""Actual old/new frozen adapters and native engine, before generated HTTP tests."""
from pathlib import Path
import hashlib,json,os,subprocess
R=Path(__file__).resolve().parents[1];W=R/'work/integration-phase39'

def run(config,catalog,home,binary):
    from fusion_native import call
    expected_version=json.loads((R/'src-tauri/tauri.conf.json').read_text(encoding='utf-8'))['version']
    status=call(config,'status');assert status['version']==expected_version and status['loaded'] and status['vision_key'],status
    unit=json.loads((W/'native-unit-report.json').read_text(encoding='utf-8'));assert hashlib.sha256(binary.read_bytes()).hexdigest()==unit['nativeBinarySha256']
    old=Path('C:/PhotoFusion/outputs/Photo-Fusion-0.46.0-Windows-x64/librephotos/librephotos.exe')
    new=R/'src-tauri/resources/librephotos/librephotos.exe';probe=home/'frozen-upgrade';probe.mkdir()
    cfg=probe/'config-private.json';cfg.write_text(json.dumps(config),encoding='utf-8');spec=probe/'spec-private.json'
    spec.write_text(json.dumps(dict(home=str(probe.resolve()),config=str(cfg.resolve()),oldExe=str(old),newExe=str(new.resolve()))),encoding='utf-8')
    script=R/'scripts/analysis-plan-frozen-child.py'
    code=f"import runpy; runpy.run_path({str(script.resolve())!r})['frozen_child'](globals().get('__compiled__'))"
    for mode,exe,expected in [('old',old,78),('new',new,0)]:
        data=probe/(mode+'-django-data');photos=probe/(mode+'-photos');photos.mkdir()
        env={**os.environ,'DJANGO_SETTINGS_MODULE':'librephotos.settings.standalone','FUSION_PLAN_UPGRADE_SPEC':str(spec.resolve()),'FUSION_PLAN_UPGRADE_MODE':mode};env.pop('PHOTO_FUSION_HOST_CONFIG',None)
        p=subprocess.run([str(exe),'--data-dir',str(data.resolve()),'--photos',str(photos.resolve()),'manage','shell','-c',code],env=env,capture_output=True,timeout=150,creationflags=subprocess.CREATE_NO_WINDOW)
        (probe/(mode+'-frozen.log')).write_bytes(p.stdout+p.stderr);assert p.returncode==expected,(mode,(p.stdout+p.stderr)[-4000:])
    report=json.loads((probe/'frozen-plan-upgrade-child-report.json').read_text(encoding='utf-8'))
    previous=json.loads((W.parent/'integration-phase38/service-tested-inputs.json').read_text(encoding='utf-8'))
    assert report['sourceHashes']['oldAnalysis']==previous['deployment/librephotos/fusion_analysis.py']
    assert report['sourceHashes']['oldSemantic']==previous['deployment/librephotos/fusion_semantic.py']
    for name,key in [('fusion_analysis.py','newAnalysis'),('fusion_semantic.py','newSemantic')]:assert hashlib.sha256((R/'deployment/librephotos'/name).read_bytes()).hexdigest()==report['sourceHashes'][key]
    report.update(work=str(probe),oldExecutable=str(old),newExecutable=str(new),actualNativeVersion=status['version'],actualLoadedVisionKey=status['vision_key'],nativeBinarySha256=unit['nativeBinarySha256'])
    (W/'native-plan-upgrade-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print('PASS actual frozen46 exit/47 upgrade, unchanged UUID/vector/source keys and real remaining2 encodes',flush=True)
