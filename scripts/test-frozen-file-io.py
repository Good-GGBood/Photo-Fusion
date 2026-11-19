"""Frozen Python 3.11 long-path IO with generated originals only."""
from pathlib import Path
import argparse,hashlib,json,os,subprocess,sys,uuid
ROOT=Path(__file__).resolve().parents[1]


def child(build):
    assert getattr(build,'standalone',False) and sys.version_info[:2]==(3,11)
    spec=json.loads(Path(os.environ['FUSION_FILE_IO_QA']).read_text(encoding='utf-8'))
    import fusion_file_io as files
    assert Path(files.__file__).resolve().parent==Path(spec['runtime']).resolve()
    assert hashlib.sha256(Path(files.__file__).read_bytes()).hexdigest()==spec['sourceHash']
    base=Path(spec['home']);home=base/('long-'+uuid.uuid4().hex[:6]);home.mkdir()
    directory=home/('x'*max(1,220-len(str(home))));directory.mkdir()
    original=directory/'original.jpg';original.write_bytes(b'generated frozen-runtime original')
    before=files.fingerprint(original);temporary=directory/'.photofusion-copy.part';target=directory/'target.jpg'
    parked=directory/('.photofusion-'+uuid.uuid4().hex+'.cleanup')
    assert len(str(original))<260<len(str(parked))
    files.stage_copy(original,temporary,before);files.rename_no_replace(temporary,target)
    assert files.remove_original(original,parked,before) is None
    assert not original.exists() and files.matches(target,before,False)
    source=directory/'late-source.jpg';source.write_bytes(b'generated source preserved')
    competing=directory/'late-target.jpg';competing.write_bytes(b'late unrelated data')
    try:files.rename_no_replace(source,competing)
    except FileExistsError:pass
    else:raise AssertionError('late destination was replaced')
    assert source.read_bytes()==b'generated source preserved' and competing.read_bytes()==b'late unrelated data'
    report=dict(passed=True,actualFrozenPython=True,python=list(sys.version_info[:3]),sourceHash=spec['sourceHash'],
        checks=['extended cleanup boundary','copy checksum and ownership','no-replace collision'],
        generatedOnly=True,personalWrites=False,http=False,gui=False)
    Path(spec['report']).write_text(json.dumps(report,indent=2),encoding='utf-8')
    print('FROZEN_FILE_IO_PASS',flush=True)


def main(exe):
    home=ROOT/'work'/('fio-'+uuid.uuid4().hex[:6]);home.mkdir(parents=True)
    photos=home/'photos';photos.mkdir()
    source=ROOT/'deployment/librephotos/fusion_file_io.py'
    spec=home/'probe.json';report=home/'report.json'
    spec.write_text(json.dumps(dict(runtime=str(exe.parent),home=str(home),sourceHash=hashlib.sha256(source.read_bytes()).hexdigest(),report=str(report))),encoding='utf-8')
    env=dict(os.environ,DJANGO_SETTINGS_MODULE='librephotos.settings.standalone',FUSION_FILE_IO_QA=str(spec),PYTHONDONTWRITEBYTECODE='1')
    env.pop('PHOTO_FUSION_HOST_CONFIG',None)
    code=f"import runpy;runpy.run_path({str(Path(__file__).resolve())!r})['child'](globals().get('__compiled__'))"
    result=subprocess.run([str(exe),'--data-dir',str(home/'data'),'--photos',str(photos),'manage','shell','-c',code],
        cwd=exe.parent,env=env,capture_output=True,timeout=150,creationflags=subprocess.CREATE_NO_WINDOW)
    (home/'child.log').write_bytes(result.stdout+result.stderr)
    assert result.returncode==0 and b'FROZEN_FILE_IO_PASS' in result.stdout,(result.stdout+result.stderr)[-3000:]
    value=json.loads(report.read_text())
    assert value['passed']
    print('PASS frozen Python 3.11 boundary IO, real Windows no-replace and exact source binding; report',report,flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--exe',required=True,type=Path)
    main(parser.parse_args().exe.resolve())
