from pathlib import Path
import json,os,subprocess
R=Path(__file__).resolve().parents[1];W=R/'work/integration-phase29';results=[]
W.mkdir(parents=True,exist_ok=True)
for zone in ('UTC','Asia/Shanghai','America/New_York'):
 env={**os.environ,'TZ':zone};result=subprocess.run(['node','--experimental-vm-modules','--test','tests/calendarDate.test.mjs'],cwd=R/'src-vite',env=env,capture_output=True)
 (W/('calendar-display-'+zone.replace('/','-')+'.log')).write_bytes(result.stdout+result.stderr)
 assert result.returncode==0,(zone,(result.stdout+result.stderr).decode('utf-8',errors='replace')[-3500:])
 results.append(dict(timezone=zone,returncode=result.returncode));print('PASS real JS Date/Intl, epoch0/negative/missing, year1..99 and local/DST bounds:',zone,flush=True)
(W/'calendar-display-report.json').write_text(json.dumps(dict(passed=True,runs=results,scope='Real production utility/date functions, actual JS Date/Intl in separate processes; config/Tauri providers stubbed, no browser or native GUI claim.'),indent=2),encoding='utf-8')
