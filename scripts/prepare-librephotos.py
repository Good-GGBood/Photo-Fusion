"""Prepare the official pinned Windows standalone without Docker or Python installs.

Run with a build-time Python 3.11+. The distributed desktop includes this runtime;
the end user needs no Python. An existing verified ZIP is reused.
"""
from pathlib import Path
import argparse
import hashlib
import json
import urllib.request
import zipfile

VERSION = '1.4.0'
NAME = f'librephotos-{VERSION}-windows-x64.zip'
SHA256 = 'e39f1de4da09c38ad7e623825f35179dc5e30ba1587aca6908942c27b65f33f7'
SIZE = 450036585
URL = f'https://github.com/LibrePhotos/librephotos/releases/download/{VERSION}/{NAME}'


def main():
    root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archive', type=Path, default=root / 'work/librephotos-replacement' / NAME)
    parser.add_argument('--destination', type=Path, default=root / 'src-tauri/resources')
    args = parser.parse_args()
    archive = args.archive
    archive.parent.mkdir(parents=True, exist_ok=True)
    if not archive.is_file():
        temp = archive.with_suffix('.partial')
        with urllib.request.urlopen(URL, timeout=90) as response, temp.open('wb') as output:
            while block := response.read(1024 * 1024): output.write(block)
        temp.replace(archive)
    with archive.open('rb') as data: digest = hashlib.file_digest(data, 'sha256').hexdigest()
    if archive.stat().st_size != SIZE or digest != SHA256:
        raise RuntimeError('Official LibrePhotos archive checksum/size mismatch; no extraction performed.')
    destination = args.destination.resolve()
    destination.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive) as source:
        if source.testzip() is not None: raise RuntimeError('ZIP CRC failed')
        for entry in source.infolist():
            target = (destination / entry.filename).resolve()
            if not target.is_relative_to(destination) or '\\' in entry.filename:
                raise RuntimeError('Unsafe ZIP entry')
        source.extractall(destination)
    runtime = destination / 'librephotos'
    if not (runtime / 'librephotos.exe').is_file(): raise RuntimeError('Official executable missing')
    (runtime / 'PHOTO-FUSION-RUNTIME.json').write_text(json.dumps({
        'version': VERSION, 'source': URL, 'sha256': SHA256, 'bytes': SIZE,
        'license': 'MIT', 'modifiedBinary': False,
    }, indent=2), encoding='utf-8')
    print(f'Prepared official LibrePhotos {VERSION}; SHA-256 and ZIP CRC verified.')


if __name__ == '__main__': main()
