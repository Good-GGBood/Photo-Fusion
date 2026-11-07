"""Start an isolated official service and junction view for desktop acceptance.
No personal database, login or media is used. Keep alive until stop.json exists.
"""
from pathlib import Path
import json, os, subprocess, sys, time, uuid
from PIL import Image, ImageDraw
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0,str(ROOT/'mobile-client/apps/backend/scripts'))
import smoke_standalone as smoke

def main():
    work=ROOT/'work/desktop-integration'/('service-'+uuid.uuid4().hex[:12])
    layout=smoke.Layout(work);layout.create()
    previous=ROOT/'work/desktop-integration/qa-service.json'
    if previous.exists():
        cached=Path(json.loads(previous.read_text(encoding='utf-8'))['work'])/'data/protected_media/data_models'
        target=layout.data/'protected_media/data_models'
        if cached.is_dir():
            for item in cached.rglob('*'):
                if item.is_file() and not item.name.endswith(('.part','.partial')):
                    output=target/item.relative_to(cached);output.parent.mkdir(parents=True,exist_ok=True);os.link(item,output)
    source=work/'existing-originals';source.mkdir()
    phone=work/'phone-originals';phone.mkdir()
    view=layout.library/'views/qa/user-1/stable';view.mkdir(parents=True)
    for i in range(3):
        image=Image.new('RGB',(1200,800),[(185,100,55),(35,110,120),(82,72,140)][i]);draw=ImageDraw.Draw(image)
        draw.rectangle((100+i*90,100,900,600),outline='white',width=12);draw.text((130,140),f'Photo Fusion fixture {i+1}',fill='white')
        exif=Image.Exif();exif[36867]=f'2026:10:2{i} 12:30:00';image.save(source/f'fixture-{i+1}.jpg',exif=exif)
    for name,target in [('folder-1',source),('folder-2',phone)]:
        subprocess.run(['powershell','-NoProfile','-Command',f"New-Item -ItemType Junction -Path '{view/name}' -Target '{target}' | Out-Null"],check=True)
    web,*ports=smoke.free_ports(1+len(smoke.SERVICES));env=smoke.app_environment(os.environ,dict(zip(smoke.SERVICES,ports,strict=True)))
    env.update(DJANGO_SETTINGS_MODULE='fusion_settings',ALLOW_UPLOAD='true',FEATURE_FACE_DETECTION='false',FEATURE_FACE_CLUSTER='false',FEATURE_IMAGE_CAPTIONING='false',FEATURE_REVERSE_GEOCODING='false',FEATURE_SCENE_CLASSIFICATION='false')
    app=smoke.App([str(ROOT/'src-tauri/resources/librephotos/librephotos.exe')],layout,env)
    api=smoke.Api(f'http://127.0.0.1:{web}')
    manifest=ROOT/'work/desktop-integration/qa-service.json'
    try:
        app.start(web);smoke.wait_ready(app,api)
        assert api.json('GET','/api/firsttimesetup/')['isFirstTimeSetup'] is True
        data={'url':api.base_url,'source':str(source),'phone':str(phone),'scan':str(view),'upload':str(view/'folder-2'),'work':str(work),'stop':str(work/'stop.json')}
        manifest.write_text(json.dumps(data),encoding='utf-8')
        print(f'Isolated service ready on port {web}; generated photos only.',flush=True)
        deadline=time.monotonic()+2400
        while time.monotonic()<deadline and not Path(data['stop']).exists():
            if not app.running():raise RuntimeError('Isolated service exited unexpectedly')
            time.sleep(2)
    finally:smoke.clean_up(app)

if __name__=='__main__':main()
