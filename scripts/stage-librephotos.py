"""Stage immutable runtime resources without generated worker-name EXE copies."""
from pathlib import Path
import os
ROOT=Path(__file__).resolve().parent.parent
ROLES={'captions','faces','jobs','metadata','similarity','tags','thumbnails','worker'}

def main():
    source=ROOT/'src-tauri/resources/librephotos';target=ROOT/'work/librephotos-build'
    assert target.resolve().is_relative_to((ROOT/'work').resolve())
    count=0
    for item in source.rglob('*'):
        if not item.is_file() or '__pycache__' in item.parts:continue
        if item.name in {f'librephotos-{role}.exe' for role in ROLES}:continue
        output=target/item.relative_to(source);output.parent.mkdir(parents=True,exist_ok=True)
        if output.exists() and os.path.samefile(item,output):continue
        temporary=output.with_name(output.name+'.fusion-staging')
        os.link(item,temporary);os.replace(temporary,output);count+=1
    print(f'LibrePhotos build staging ready: {count} new links; generated worker EXEs excluded.')

if __name__=='__main__':main()
