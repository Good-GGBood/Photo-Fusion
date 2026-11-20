"""Generate private real JPEG/H264/QuickTime fixture under work/.
Run before scripts/test-native-media.py; no personal originals are used.
Camera RAW/HEIC samples are separate local QA inputs; see MEDIA-UPLOAD-INTEGRATION.md.
"""
from pathlib import Path
import hashlib,importlib.util,io,json,sqlite3,subprocess,sys,uuid
from PIL import Image
R=Path(__file__).resolve().parents[1];W=R/'work/phase5/media-fixture';W.mkdir(parents=True,exist_ok=True);root=W/('repro-'+uuid.uuid4().hex[:8]);root.mkdir();source=root/'source';source.mkdir();upload=root/'upload';upload.mkdir()
sys.path.insert(0,str(R/'deployment/librephotos'))
from fusion_catalog import Catalog
spec=importlib.util.spec_from_file_location('host_fixture',R/'scripts/test-desktop-host.py');fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
db=root/'catalog.db';fixture.database(db,source,upload)
ffmpeg=R/'src-tauri/resources/ffmpeg/ffmpeg-x86_64-pc-windows-msvc.exe';video=root/'generated.mp4'
subprocess.run([str(ffmpeg),'-v','error','-f','lavfi','-i','color=c=blue:s=320x180:r=10','-t','1.2','-c:v','libx264','-pix_fmt','yuv420p','-metadata','creation_time=2025-09-16T12:04:25Z',str(video)],check=True,creationflags=0x08000000)
output=io.BytesIO();Image.effect_noise((768,512),128).convert('RGB').save(output,format='JPEG',quality=90);jpeg=output.getvalue();mp4=video.read_bytes();assert len(jpeg)>65536 and len(mp4)>1024
xmp=b'http://ns.adobe.com/xap/1.0/\0'+f'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:Description xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:GCamera="http://ns.google.com/photos/1.0/camera/" GCamera:MicroVideo="1" GCamera:MicroVideoOffset="{len(mp4)}"/></x:xmpmeta>'.encode()
motion=jpeg[:2]+b'\xff\xe1'+(len(xmp)+2).to_bytes(2,'big')+xmp+jpeg[2:]+mp4
(upload/'Android-Motion.jpg').write_bytes(motion)
identifier='A0123456-B012-C012-D012-E01234567890';xmp=b'http://ns.adobe.com/xap/1.0/\0'+f'<rdf:Description ContentIdentifier="{identifier}"/>'.encode();(upload/'Apple-Live.JPG').write_bytes(jpeg[:2]+b'\xff\xe1'+(len(xmp)+2).to_bytes(2,'big')+xmp+jpeg[2:])
subprocess.run([str(ffmpeg),'-v','error','-i',str(video),'-c','copy','-movflags','use_metadata_tags','-metadata','com.apple.quicktime.content.identifier='+identifier,str(upload/'Apple-Live.MOV')],check=True,creationflags=0x08000000)
before={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in upload.iterdir()};cfg=dict(statePath=str(root/'state.db'),currentLibrary='one',cachePath=str(root/'cache'),ffmpeg=str(ffmpeg),libraries=[dict(id='one',name='Generated media reproduction',database=str(db),uploadPath=str(upload))]);cat=Catalog(cfg);created=cat.import_uploads('one')
with sqlite3.connect(db) as c:rows=c.execute('SELECT id,name,file_type,media_subtype,motion_photo_offset,content_identifier,live_photo_video_id FROM afiles WHERE folder_id=2 ORDER BY id').fetchall()
assert before=={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in upload.iterdir()}
by_name={row[1]:row for row in rows};defects=dict(androidMotionNotDetected=by_name['Android-Motion.jpg'][4] is None,appleIdentifierMissing=by_name['Apple-Live.JPG'][5] is None,applePairNotLinked=by_name['Apple-Live.JPG'][6] is None,appleVideoExposedAsSeparateTimelineItem=any(p['name']=='Apple-Live.MOV' for p in cat.photos()))
assert all(defects.values()),defects
report=dict(reproduced=True,defects=defects,rows=rows,created=created,fixture=str(root),expectedAndroidVideoOffset=len(motion)-len(mp4),originalBytesUnchanged=True,scope='Actual current Catalog.import_uploads against isolated native schema and generated real JPEG/H264/QuickTime resources; no main catalog, accounts or supplied personal photos touched')
(W/'upload-media-reproduction.json').write_text(json.dumps(report,indent=2),encoding='utf-8');(root/'manifest.json').write_text(json.dumps(cfg,indent=2),encoding='utf-8');print('REPRODUCED',json.dumps(defects));print('Fixture:',root)
