"""Recreate the Windows x64 AFC runtime from the recorded upstream hashes.

Run using an installed Python with pip. Downloads stay in work/; the embedded
interpreter and packages are placed only under resources/mobile/python.
"""
from pathlib import Path
import hashlib
import json
import subprocess
import shutil
import sys
import urllib.request
import zipfile

project = Path(__file__).resolve().parent.parent
mobile = project / 'src-tauri/resources/mobile'
lock = json.loads((mobile/'requirements-lock.json').read_text(encoding='utf-8'))
work = project/'work/mobile-runtime-build'
work.mkdir(parents=True, exist_ok=True)
archive = work/f'python-{lock["python"]}-embed-amd64.zip'
if not archive.exists():
    urllib.request.urlretrieve(lock['pythonUrl'], archive)
with archive.open('rb') as source:
    if hashlib.file_digest(source, 'sha256').hexdigest() != lock['pythonSha256']:
        raise RuntimeError('Embedded Python SHA-256 mismatch')
runtime = mobile/'python'
runtime.mkdir(exist_ok=True)
with zipfile.ZipFile(archive) as package:
    package.extractall(runtime)
(runtime/'python313._pth').write_text('python313.zip\n.\nLib/site-packages\nimport site\n', encoding='utf-8')
subprocess.run([sys.executable,'-m','pip','download','--no-deps','--dest',str(work),'pip==26.2'], check=True)
pip_dir = work/'pip'
pip_dir.mkdir(exist_ok=True)
with zipfile.ZipFile(next(work.glob('pip-26.2-*.whl'))) as package:
    package.extractall(pip_dir)
subprocess.run([str(runtime/'python.exe'),str(pip_dir/'pip'),'install','--disable-pip-version-check',
                '--require-hashes','--target',str(runtime/'Lib/site-packages'),
                '-r',str(mobile/'requirements-lock.txt')], check=True)
# This program uses AFC/Lockdown only, not screen recording. PyAV and its
# separate FFmpeg build are not imported by these modules and are omitted.
site=(runtime/'Lib/site-packages').resolve()
for folder in [site/'av',site/'av.libs',*site.glob('av-*.dist-info')]:
    resolved=folder.resolve()
    if not resolved.is_relative_to(site):
        raise RuntimeError('Unexpected package removal target')
    if resolved.is_dir():
        shutil.rmtree(resolved)
print('Pinned AFC runtime prepared.')
