"""Package corresponding editable source; exclude secrets and generated runtimes."""
from pathlib import Path
import argparse,json,os,zipfile
ROOT=Path(__file__).resolve().parent.parent
OUTPUT=ROOT/'work'/'source-exports'
SKIP_DIRS={'.git','node_modules','work','target','dist','dist-fusion','.vscode','.expo','.gradle','.cxx','.kotlin','__pycache__','build','.venv','venv','.idea','.cache'}
RUNTIMES={'src-tauri/resources/models','src-tauri/resources/ffmpeg','src-tauri/resources/librephotos','src-tauri/resources/mobile/python'}
def allowed(path):
    name=path.name.lower()
    if ".pfvault" in name or name.endswith(".hc"):return False
    if name in {'.git','receiver-loopback.json','secret.key','receiver.json','credentials.json','token.json','host-private.json','desktop-host.sqlite3'}:return False
    if name.startswith('.env') and name not in {'.env.example','.env.sample','.env.template'}:return False
    return path.suffix.lower() not in {'.log','.dpapi','.pyc','.keystore','.jks','.p12','.pfx','.pem','.key','.apk','.ipa','.aab','.zip','.exe','.dll','.pdb','.lib','.obj','.pyd'}
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--name',help='An explicit ZIP filename, for a matching mobile-source release')
    args=parser.parse_args()
    version=json.loads((ROOT/'src-tauri/tauri.conf.json').read_text(encoding='utf-8-sig'))['version']
    OUTPUT.mkdir(parents=True,exist_ok=True)
    name=args.name or f'Photo-Fusion-Desktop-{version}-Source.zip'
    if Path(name).name!=name or not name.endswith('.zip') or '/' in name or '\\' in name:raise ValueError('Expected a ZIP filename only')
    archive=OUTPUT/name
    if archive.exists():raise FileExistsError('Keep published source packages immutable: '+str(archive))
    count=0
    with zipfile.ZipFile(archive,'w',zipfile.ZIP_DEFLATED,compresslevel=6) as out:
        for current,folders,files in os.walk(ROOT):
            base=Path(current)
            folders[:]=[n for n in folders if n not in SKIP_DIRS and (base/n).relative_to(ROOT).as_posix() not in RUNTIMES]
            for name in sorted(files):
                path=base/name
                if path.is_file() and allowed(path):out.write(path,'photo-fusion/'+path.relative_to(ROOT).as_posix());count+=1
    print(f'Corresponding source: {archive}; {count} files, {archive.stat().st_size} bytes. Private signing keys and configurations excluded.')
if __name__=='__main__':main()
