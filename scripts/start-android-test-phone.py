"""Start a dedicated Android QA device without an interactive console.

Use pythonw.exe for a Desktop shortcut. Logs stay in the selected QA work folder.
No device wipe, software CPU fallback, OS configuration change or shared ADB reset.
"""
from pathlib import Path
import argparse,ctypes,json,os,re,subprocess,sys,time

def main():
    p=argparse.ArgumentParser(description=__doc__)
    for name in ('sdk','emulator','avd-home','avd-name','data','work'):p.add_argument('--'+name,required=True)
    p.add_argument('--port',type=int,default=5588);p.add_argument('--diagnose-only',action='store_true');p.add_argument('--no-dialog',action='store_true');a=p.parse_args()
    work=Path(a.work).resolve();work.mkdir(parents=True,exist_ok=True)
    sdk=Path(a.sdk).resolve();emulator=Path(a.emulator).resolve();avds=Path(a.avd_home).resolve();data=Path(a.data).resolve()
    assert os.name=='nt' and all(x.exists() for x in (sdk,emulator,avds,data))
    assert emulator.name.lower()=='emulator.exe' and data.name.endswith('.avd')
    assert re.fullmatch(r'[A-Za-z0-9_.-]+',a.avd_name) and 5554<=a.port<=5682 and not a.port%2
    env=dict(os.environ,ANDROID_HOME=str(sdk),ANDROID_SDK_ROOT=str(sdk),ANDROID_AVD_HOME=str(avds));env.pop('ANDROID_I_WANT_MY_TCG',None)
    flags=subprocess.CREATE_NO_WINDOW
    def call(args,timeout=20):return subprocess.run(list(map(str,args)),env=env,capture_output=True,timeout=timeout,creationflags=flags)
    check=call([emulator,'-accel-check']);message=check.stdout.decode('utf-8',errors='replace')+check.stderr.decode('utf-8',errors='replace')
    status=dict(hardwareAccelerationReady=check.returncode==0,acceleration=message,port=a.port,dataDirectory=str(data),runtime=str(emulator),interactiveConsole=False,atUnix=time.time())
    (work/'launcher-preflight.json').write_text(json.dumps(status,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    if a.diagnose_only:return 0
    def notice(text):
        if not a.no_dialog:ctypes.windll.user32.MessageBoxW(None,text,'Photo Fusion 测试手机',0x40)
    if check.returncode:
        notice('Windows 硬件加速未就绪。如果已经启用虚拟化组件，请保存工作后重启电脑，再打开测试手机。\n\n'+message[:800]);return 2
    adb=sdk/'platform-tools/adb.exe';devices=call([adb,'devices']).stdout.decode('utf-8',errors='replace')
    existing=re.search(rf'^emulator-{a.port}\s+(\S+)',devices,re.M)
    if existing:
        if existing[1]!='device':notice('已有测试实例但尚未就绪。请先关闭原测试手机，再重新打开。')
        return 0 if existing[1]=='device' else 3
    log=work/('emulator-'+str(time.time_ns())+'.log')
    args=[str(emulator),'-avd',a.avd_name,'-datadir',str(data),'-port',str(a.port),'-accel','on','-no-audio','-no-snapshot','-gpu','swiftshader','-feature','-Vulkan','-memory','1536','-cores','2']
    with log.open('xb') as stream:
        child=subprocess.Popen(args,cwd=work,env=env,stdin=subprocess.DEVNULL,stdout=stream,stderr=subprocess.STDOUT,creationflags=flags)
        status.update(started=True,pid=child.pid,serial=f'emulator-{a.port}',log=str(log),visible=True)
        (work/'emulator-process.json').write_text(json.dumps(status,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
        code=child.wait()
    (work/'emulator-exit.json').write_text(json.dumps(dict(pid=child.pid,exitCode=code,log=str(log)),indent=2)+'\n',encoding='utf-8')
    if code:notice('模拟器未能启动。诊断日志保存在：\n'+str(log))
    return code

if __name__=='__main__':
    try:raise SystemExit(main())
    except Exception as e:
        if '--no-dialog' not in sys.argv:ctypes.windll.user32.MessageBoxW(None,str(e),'Photo Fusion 测试手机',0x10)
        raise
