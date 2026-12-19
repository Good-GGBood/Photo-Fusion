"""Add pinned hash dependencies and the Windows libvips upload remedy, preserving EXE.
Run after prepare-librephotos.py. Sources, wheel hash and compatibility file hashes
are recorded in PHOTO-FUSION-COMPAT.json; original official marker stays intact.
"""
from pathlib import Path
import hashlib,json,re,urllib.request,zipfile
ROOT=Path(__file__).resolve().parent.parent

def write_changed(path,data):
    if path.is_file() and path.read_bytes()==data:return
    path.parent.mkdir(parents=True,exist_ok=True)
    temporary=path.with_name(path.name+'.fusion-preparing')
    temporary.write_bytes(data);temporary.replace(path)

def prepare(runtime):
    import runpy
    runpy.run_path(str(ROOT/'scripts/generate-media-contract.py'))['write_contract']()
    version='4.3.2'
    metadata=json.load(urllib.request.urlopen(f'https://pypi.org/pypi/ImageHash/{version}/json',timeout=30))
    item=next(p for p in metadata['urls'] if p['filename']==f'ImageHash-{version}-py2.py3-none-any.whl')
    if item['digests']['sha256']!='02b0f965f8c77cd813f61d7d39031ea27d4780e7ebcad56c6cd6a709acc06e5f':raise RuntimeError('Pinned ImageHash digest changed')
    archive=ROOT/'work/desktop-integration'/item['filename'];archive.parent.mkdir(parents=True,exist_ok=True)
    if not archive.exists():urllib.request.urlretrieve(item['url'],archive)
    digest=hashlib.sha256(archive.read_bytes()).hexdigest()
    if digest!=item['digests']['sha256']:raise RuntimeError('ImageHash wheel checksum mismatch')
    with zipfile.ZipFile(archive) as z:
        for member in z.namelist():
            if member.startswith('imagehash/') and not member.endswith('/'):
                target=runtime/member
                if not target.resolve().is_relative_to(runtime.resolve()):raise RuntimeError('Unsafe wheel member')
                write_changed(target,z.read(member))
        notice=next(n for n in z.namelist() if n.endswith('/LICENSE'))
        (ROOT/'docs/fusion/LICENSE-imagehash.txt').write_bytes(z.read(notice))
    # The bundled scipy 1.17.1 includes scipy.fft but omitted the dynamically
    # imported legacy fftpack wrapper used by ImageHash.phash. Keep the exact
    # upstream wrapper and its compatible frozen FFT implementation.
    scipy_meta=json.load(urllib.request.urlopen('https://pypi.org/pypi/scipy/1.17.1/json',timeout=30))
    scipy_item=next(p for p in scipy_meta['urls'] if p['filename']=='scipy-1.17.1-cp311-cp311-win_amd64.whl')
    scipy_archive=archive.parent/scipy_item['filename']
    scipy_digest='d30e57c72013c2a4fe441c2fcb8e77b14e152ad48b5464858e07e2ad9fbfceff'
    if scipy_item['digests']['sha256']!=scipy_digest:raise RuntimeError('Pinned SciPy digest changed')
    if not scipy_archive.exists() or hashlib.sha256(scipy_archive.read_bytes()).hexdigest()!=scipy_digest:
        temporary=scipy_archive.with_suffix('.download')
        with urllib.request.urlopen(scipy_item['url'],timeout=90) as response,temporary.open('wb') as output:
            while block:=response.read(1024*1024):output.write(block)
        if hashlib.sha256(temporary.read_bytes()).hexdigest()!=scipy_digest:raise RuntimeError('SciPy wheel checksum mismatch')
        temporary.replace(scipy_archive)
    scipy_files={}
    with zipfile.ZipFile(scipy_archive) as z:
        for member in z.namelist():
            if member.startswith('scipy/fftpack/') and member.endswith(('.py','.pyd')) and '/tests/' not in member:
                data=z.read(member);output=runtime/member
                if not output.resolve().is_relative_to(runtime.resolve()):raise RuntimeError('Unsafe SciPy member')
                write_changed(output,data)
                scipy_files[member]=hashlib.sha256(data).hexdigest()
        notice=next(n for n in z.namelist() if n.endswith('/LICENSE.txt') and '.dist-info/' in n)
        (ROOT/'docs/fusion/LICENSE-scipy-fftpack.txt').write_bytes(z.read(notice))
    files={}
    for name in ['fusion_settings.py','fusion_compat.py','fusion_host.py','fusion_lan.py','fusion_upload_resume.py','fusion_upload_resume.openapi.json','fusion_catalog.py','fusion_media.py','fusion_media_jobs.py','fusion_media_types.json','fusion_native.py','fusion_smart.py','fusion_events.py','fusion_people.py','fusion_people_edits.py','fusion_faces.sql','fusion_face_visibility.sql','fusion_face_jobs.py','fusion_analysis.py','fusion_mutations.py','fusion_photo_tags.py','fusion_tag_state.sql','fusion_conflicts.py','fusion_albums.py','fusion_permissions.py','fusion_file_coord.py','fusion_file_io.py','fusion_windows_files.py','fusion_file_plan.py','fusion_file_operations.py','fusion_file_execution.py','fusion_local_files.py','fusion_folder_io.py','fusion_local_folders.py','fusion_file_worker.py','fusion_file_routes.py','fusion_state.sql','fusion_revisions.sql','fusion_shares_native.sql','fusion_shares.sql','fusion_shares.py','fusion_share_changes.py','fusion_share_views.py','fusion_share_http.py','fusion_share_media.py','fusion_share_media_jobs.py','fusion_share_page.html']:
        source=ROOT/'deployment/librephotos'/name;write_changed(runtime/name,source.read_bytes())
        files[name]=hashlib.sha256(source.read_bytes()).hexdigest()
    for name in ('fusion_search_settings.py','fusion_folder_recycle.py','fusion_folder_recycle.sql','fusion_account.openapi.json','fusion_capture_time.py','fusion_capture_time.sql','fusion_capture_time.openapi.json','fusion_scenes.py','fusion_scenes.json','fusion_copy_files.py','fusion_directory_copy.py','fusion_organize.py','fusion_semantic.py','fusion_folder_snapshot.py','fusion_discovery.py','fusion_discovery_registration.py','fusion_discovery.sql','fusion_watch.py','fusion_analysis_plan.py','fusion_analysis_plan.sql'):
        source=ROOT/'deployment/librephotos'/name;write_changed(runtime/name,source.read_bytes())
        files[name]=hashlib.sha256(source.read_bytes()).hexdigest()
    preferences=ROOT/'deployment/librephotos'
    css=(preferences/'client-preferences.css').read_text(encoding='utf-8')
    script=(preferences/'client-preferences.js').read_text(encoding='utf-8')
    index=runtime/'frontend_build/index.html';html=index.read_text(encoding='utf-8')
    html=re.sub(r'<!-- photo-fusion-preferences:start -->.*?<!-- photo-fusion-preferences:end -->','',html,flags=re.S)
    injected=f'<!-- photo-fusion-preferences:start --><style>{css}</style><script>{script}</script><!-- photo-fusion-preferences:end -->'
    write_changed(index,html.replace('</head>',injected+'</head>').encode('utf-8'))
    files['frontend_build/index.html']=hashlib.sha256(index.read_bytes()).hexdigest()
    record={'officialBinaryModified':False,'uploadRemedySource':'https://github.com/libvips/pyvips/issues/249','files':files,
        'ImageHash':{'version':version,'source':'https://github.com/JohannesBuchner/imagehash','wheel':item['url'],'sha256':digest,'license':'BSD-2-Clause'},
        'scipy.fftpack':{'version':'1.17.1','source':'https://github.com/scipy/scipy','wheel':scipy_item['url'],'sha256':scipy_digest,'files':scipy_files,'license':'BSD-3-Clause','scope':'Matching official scipy.fftpack Python files and convolve extension; existing frozen scipy.fft is reused'}}
    write_changed(runtime/'PHOTO-FUSION-COMPAT.json',json.dumps(record,indent=2).encode('utf-8'))
    print('Prepared pinned hash dependencies and Windows upload cache remedy; official EXE unchanged.')

if __name__=='__main__':prepare(ROOT/'src-tauri/resources/librephotos')
