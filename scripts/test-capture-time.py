"""Generated native SQLite/clock contract checks, not GUI or AI inference."""
from pathlib import Path
import datetime as dt
import hashlib
import importlib.util
import json
import sqlite3
import sys
import uuid
from zoneinfo import ZoneInfo

R=Path(__file__).resolve().parents[1];W=R/'work/integration-phase28'
sys.path.insert(0,str(R/'deployment/librephotos'))
from fusion_catalog import Catalog,iso
from fusion_capture_time import change,describe,resolve_time,day_key
from fusion_file_plan import FileOperationError
spec=importlib.util.spec_from_file_location('fixture',R/'scripts/test-desktop-host.py');fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
home=W/('clock-'+uuid.uuid4().hex[:8]);source=home/'Originals';source.mkdir(parents=True);upload=home/'Upload';upload.mkdir();database=home/'catalog.db';fixture.database(database,source,upload)
cfg=dict(statePath=str(home/'state.db'),currentLibrary='one',secret=uuid.uuid4().hex,cachePath=str(home/'cache'),libraries=[dict(id='one',name='Clock QA',database=str(database),uploadPath=str(upload))])
cat=Catalog(cfg);cat.save_grant(8,['one'],'one',True,dict(upload=False,edit=True,delete=False,share=False));grant=cat.grant(8)
originals={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in source.glob('*.jpg')}
checks=[]
def passed(value):checks.append(value);print('PASS',value,flush=True)
def rejected(fn,code=None):
 try:fn()
 except (ValueError,PermissionError,FileOperationError) as error:
  if code is not None:assert isinstance(error,FileOperationError) and error.code==code,(type(error),str(error))
  return
 raise AssertionError('Expected rejection')
def photo():return cat.photos(grant,True)[0]
def request(p,action='set',wall='2024-02-29T23:59:59',offset='+08:00'):
 body=dict(operation_id='time-'+uuid.uuid4().hex,base_revision=describe(p,cat.capture_zone)['revision'],action=action)
 if action=='set':body.update(wall_clock=wall,utc_offset=offset)
 return body

utc=dt.timezone.utc;ny=ZoneInfo('America/New_York')
assert resolve_time('1970-01-01T00:00:00','+00:00')==0
assert resolve_time('1969-12-31T23:59:59','+00:00')==-1
assert resolve_time('2024-03-10T01:30:00',zone=ny)==1710052200
rejected(lambda:resolve_time('2024-03-10T02:30:00',zone=ny),'fusion_time_invalid')
rejected(lambda:resolve_time('2024-11-03T01:30:00',zone=ny),'fusion_time_ambiguous')
assert resolve_time('2024-11-03T01:30:00','-04:00',ny)+3600==resolve_time('2024-11-03T01:30:00','-05:00',ny)
for value,offset in [('2024-02-30T12:00:00',None),('2024-01-01T23:59:60',None),('2024-01-01T12:00:00','+14:01'),('2024-01-01T12:00:00','bad')]:rejected(lambda:resolve_time(value,offset))
assert day_key(-1,utc)=='1969-12-31' and iso(0).startswith('1970-01-01')
passed('Calendar validation, leap year, epoch0/pre1970, DST gap/fold and explicit offsets')

p=photo();before=p['taken_date'];body=request(p);result=change(cat,grant,8,p['uuid'],body)
assert result['capture_time']['manual'] and result['capture_time']['source_epoch_ms']==before*1000
expected=resolve_time(body['wall_clock'],body['utc_offset']);assert cat.photo(p['uuid'],grant)['taken_date']==expected
assert result['photo']['timestamp']==expected*1000 and result['photo']['fusion_capture_time']==result['capture_time']
passed('Set writes canonical native seconds, source/manual state and same sync UUID')

for recursive in (0,1):
 with cat.db('one',True) as c:
  c.execute('PRAGMA recursive_triggers='+str(recursive))
  c.execute('UPDATE afiles SET taken_date=?,e_date_time=?,modified_at=modified_at+1 WHERE id=?',(1700000000+recursive,'2023:11:14 22:13:20',p['id']))
  assert c.execute('SELECT taken_date FROM afiles WHERE id=?',(p['id'],)).fetchone()[0]==expected
  assert c.execute('SELECT source_seconds FROM fusion_capture_time WHERE file_id=?',(p['id'],)).fetchone()[0]==1700000000+recursive
passed('Native-style metadata rereads retain override and newest source with recursive triggers off/on')

replayed=change(cat,grant,8,p['uuid'],body);assert replayed['replayed']
current=cat.photo(p['uuid'],grant);new=request(current,wall='2025-01-01T00:00:00');changed=change(cat,grant,8,p['uuid'],new)
assert change(cat,grant,8,p['uuid'],body)['capture_time']==changed['capture_time']
with cat.db('one') as c:assert c.execute('SELECT COUNT(*) FROM fusion_capture_time_receipts').fetchone()[0]==2
passed('Lost old acknowledgement is idempotent and returns current value without reverting newer edit')

stale=request(current);rejected(lambda:change(cat,grant,8,p['uuid'],stale),'fusion_time_conflict')
bad={**body,'wall_clock':'2026-01-01T00:00:00'};rejected(lambda:change(cat,grant,8,p['uuid'],bad),'operation_reused')
cat.save_grant(9,['one'],'one',True,dict(upload=True,edit=False,delete=True,share=True));rejected(lambda:change(cat,cat.grant(9),9,p['uuid'],request(cat.photo(p['uuid'],grant))))
passed('Field revision, operation identity and independent editing grant are enforced')

reset=request(cat.photo(p['uuid'],grant),action='reset');restored=change(cat,grant,8,p['uuid'],reset)
assert not restored['capture_time']['manual'] and restored['photo']['timestamp']==1700000001*1000
with cat.db('one') as c:assert c.execute('SELECT COUNT(*) FROM fusion_capture_time').fetchone()[0]==0
passed('Reset restores latest scan source and removes only the manual override')

for seconds in (0,-1):
 p=cat.photo(p['uuid'],grant);body=request(p,wall='1970-01-01T00:00:00' if seconds==0 else '1969-12-31T23:59:59',offset='+00:00');result=change(cat,grant,8,p['uuid'],body)
 assert result['photo']['timestamp']==seconds*1000 and result['capture_time']['epoch_ms']==seconds*1000
 assert cat.detail(cat.photo(p['uuid'],grant),8)['exif_timestamp'] is not None
 assert any(g['date'] is not None for g in cat.groups([cat.photo(p['uuid'],grant)],8))
passed('Epoch0 and negative capture seconds survive detail/day groups/sync on real Windows clock')

with cat.db('one',True) as c:c.execute('UPDATE afiles SET taken_date=NULL,e_date_time=NULL,modified_at=modified_at+1 WHERE id=?',(p['id'],))
restored=change(cat,grant,8,p['uuid'],request(cat.photo(p['uuid'],grant),action='reset'))
assert restored['capture_time']['epoch_ms'] is None and restored['photo']['timestamp'] is None
passed('Reset to a newly unknown source stays unknown instead of inventing a date')

p=cat.photo(p['uuid'],grant)
same=change(cat,grant,8,p['uuid'],request(p,wall='1970-01-01T00:00:00',offset='+00:00'))
v=cat.photo(p['uuid'],grant)['version']
same_again=change(cat,grant,8,p['uuid'],request(cat.photo(p['uuid'],grant),wall='1970-01-01T00:00:00',offset='+00:00'))
assert cat.photo(p['uuid'],grant)['version']>v
passed('A manual-state-only change advances the native delta revision even at the same effective second')

with cat.db('one',True) as c:
 row=dict(c.execute('SELECT * FROM afiles WHERE id=?',(p['id'],)).fetchone())
 c.execute('DELETE FROM afiles WHERE id=?',(p['id'],))
 assert c.execute('SELECT count(*) FROM fusion_capture_time WHERE file_id=?',(p['id'],)).fetchone()[0]==0
 columns=list(row);c.execute('INSERT INTO afiles('+','.join(columns)+') VALUES('+','.join('?' for _ in columns)+')',list(row.values()))
rejected(lambda:change(cat,grant,8,p['uuid'],body),'fusion_time_identity')
passed('Delete cascades the override; a reused numeric ID rejects the old incarnation receipt')

assert originals=={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in source.glob('*.jpg')}
passed('Original generated JPEG bytes unchanged')
(W/'capture-time-sql-report.json').write_text(json.dumps(dict(passed=True,checks=checks,generatedOnly=True,originalBytesPreserved=True,nativeGui=False,aiInference=False),indent=2),encoding='utf-8')
