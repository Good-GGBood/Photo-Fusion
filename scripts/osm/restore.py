"""Restore the pinned bundled map or combine the optional national map from public release assets."""
import argparse
import hashlib
import json
from pathlib import Path
import urllib.request
import shutil
import tempfile
import zipfile

REPO = 'Good-GGBood/Photo-Fusion'
TAG = 'osm-china-20261227'
BASE = 'b5b2b29d9f91e3fbf25a6c80d349747f92024a61a3fd72c8256a55a4bdaebb02'
FULL = '13aa5d4a5cc82f6600db71645b5f9b46e4ac3c49c082d3ebd4011af2594ab793'
CHINA = 'Photo-Fusion-China-20261227.mbtiles'


def combine(target, parts, expected):
    def digest(path):
        with path.open('rb') as stream:
            return hashlib.file_digest(stream, 'sha256').hexdigest()
    if target.is_file() and digest(target) == expected:
        print('Already verified', target)
        return
    if target.exists():
        raise FileExistsError(target)
    with tempfile.TemporaryDirectory(dir=target.parent) as temp:
        source = Path(temp)/'verified.tmp'
        with source.open('xb') as out:
            for part in parts:
                with part.open('rb') as data:
                    while chunk := data.read(1 << 20):
                        out.write(chunk)
        if digest(source) != expected:
            raise ValueError('Unexpected map SHA-256')
        source.rename(target)
    print('Verified', target)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--parts', type=Path, help='Local folder containing the downloaded map parts or base.mbtiles')
    parser.add_argument('--china', type=Path, help='Build the optional China map in this output folder')
    parser.add_argument('--apk', type=Path, help='Recover the pinned base from the Android QA APK instead')
    args = parser.parse_args()
    if args.china:
        if not args.parts:
            parser.error('Provide the downloaded .part* folder with --parts')
        combine(args.china/CHINA, sorted(args.parts.glob(CHINA+'.part*')), FULL)
        return
    target = Path(__file__).resolve().parents[2]/'mobile-client/apps/mobile/assets/atlas/base.mbtiles'
    if args.parts:
        combine(target, [args.parts/target.name], BASE)
        return
    if target.exists():
        combine(target, [], BASE)
        return
    with tempfile.TemporaryDirectory() as tmp:
        if args.apk:
            file = Path(tmp)/target.name
            with zipfile.ZipFile(args.apk) as apk:
                entry = apk.getinfo('assets/base.mbtiles')
                if entry.file_size != 25284608:
                    raise ValueError('Wrong bundled map size')
                file.write_bytes(apk.read(entry))
            combine(target, [file], BASE)
            return
        url = f"https://github.com/{REPO}/releases/download/{TAG}/base.mbtiles"
        file = Path(tmp) / target.name
        try:
            with urllib.request.urlopen(url,timeout=90) as response, file.open("xb") as stream:
                shutil.copyfileobj(response, stream)
        except OSError as exc:
            raise SystemExit("Download failed. Use --parts with the base file or --apk with a verified Android package.") from exc
        combine(target, [file], BASE)


if __name__ == '__main__':
    main()
