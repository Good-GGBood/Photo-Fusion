"""Real catalog/state transactions, synthetic bridge pages only for failure injection.
Real model/native/HTTP evidence is produced separately by test-native-scenes.py.
"""
from pathlib import Path
import hashlib,json,os,secrets,sqlite3,struct,sys,time,unittest,uuid
from unittest.mock import patch
R=Path(__file__).resolve().parents[1];W=R/'work/integration-phase30';sys.path.insert(0,os.environ.get('FUSION_SCENE_ADAPTER',str(R/'deployment/librephotos')))
from fusion_catalog import Catalog
from fusion_native import NativeUnavailable
import fusion_scenes as scenes
import fusion_analysis as analysis

class Scenes(unittest.TestCase):
 def setUp(self):
  self.work=W/('unit-'+uuid.uuid4().hex[:8]);self.work.mkdir()
  prior=json.loads((R/'work/integration-phase29/native-capture-time-report.json').read_text(encoding='utf-8'))
  source=json.loads((Path(prior['nativeWork'])/'native-ready-private.json').read_text(encoding='utf-8'))['libraries'][0]['database']
  self.database=self.work/'catalog.db'
  with sqlite3.connect(Path(source).as_uri()+'?mode=ro',uri=True) as old,sqlite3.connect(self.database) as target:old.backup(target)
  with sqlite3.connect(self.database) as c:
   c.execute('PRAGMA foreign_keys=ON');c.execute('DELETE FROM afiles');c.execute('DELETE FROM afolders');c.execute('DELETE FROM albums')
   c.execute("INSERT INTO albums(id,name,path,file_types,small_image_filter) VALUES (1,'generated',?,7,0)",(str(self.work),))
   c.execute("INSERT INTO afolders(id,album_id,name,path) VALUES (1,1,'generated',?)",(str(self.work),))
   for id in (1,2):c.execute("INSERT INTO afiles(id,folder_id,name,size,file_type,modified_at,taken_date,width,height,embeds) VALUES (?,1,?,10,1,10,0,320,240,?)",(id,f'{id}.png',struct.pack('<ff',.5,.2)))
  self.cfg=dict(secret=secrets.token_hex(32),statePath=str(self.work/'host.db'),currentLibrary='one',libraries=[dict(id='one',name='Generated',database=str(self.database),uploadPath=str(self.work),uploadView=str(self.work))])
  self.cat=Catalog(self.cfg);scenes.schema(self.cat);self.stamp='a'*64
  self.members=[dict(id=p['id'],version=str(p['version']),incarnation=p['incarnation'],vision_key=hashlib.sha256(struct.pack('<ffqq',.5,.2,10,10)).hexdigest()) for p in self.cat.photos()]
 def bridge(self,config,action,data):
  if action=='scene_manifest':return dict(results=[dict(library=id,stamp=self.stamp) for id in data['libraries']])
  self.assertEqual(action,'scene_page');return dict(library='one',number=data['number'],stamp=self.stamp,count=2,items=self.members)
 def job(self):
  row=scenes.enqueue(self.cat,'one',1)
  with self.cat.state() as c:c.execute('UPDATE analysis_jobs SET updated=0 WHERE id=?',(row['id'],))
  return row['id']
 def run_job(self,bridge=None):
  id=self.job()
  with patch.object(scenes,'call',side_effect=bridge or self.bridge):scenes.step(self.cat)
  return id
 def cache(self):
  with self.cat.state() as c:
   r=c.execute("SELECT stamp,payload FROM scene_cache WHERE library='one'").fetchone();return tuple(r) if r else None
 def test_complete_membership_is_atomic_and_survives_catalog_reopen(self):
  self.run_job();self.assertEqual([a['photo_count'] for a in scenes.albums(Catalog(self.cfg))],[2]*8)
  self.assertEqual(len({a['id'] for a in scenes.albums(self.cat)}),8)
  with self.cat.state() as c:r=dict(c.execute("SELECT * FROM analysis_jobs WHERE kind='scenes'").fetchone())
  self.assertEqual((r['state'],r['cursor']),('done',8));self.assertEqual(analysis.wire(r,None)['job_type'],904)
 def test_ordinary_scene_mirror_never_calls_native_even_if_model_is_down(self):
  self.run_job()
  with patch.object(scenes,'call',side_effect=AssertionError('inference in sync')):
   self.assertEqual(len(scenes.sync_rows(self.cat,None)),8);self.assertEqual(scenes.status(self.cat,None)['categories'],8)
 def test_cancel_during_inference_keeps_last_complete_snapshot_and_disables_automatic(self):
  self.run_job();before=self.cache();id=self.job()
  def bridge(*args):
   reply=self.bridge(*args)
   if args[1]=='scene_page':analysis.cancel(self.cat,id,{'one'})
   return reply
  with patch.object(scenes,'call',side_effect=bridge):scenes.step(self.cat)
  self.assertEqual(self.cache(),before);self.assertFalse(self.cat.setting('native_scenes_enabled')['one'])
 def test_stale_process_lease_cannot_publish(self):
  self.run_job();before=self.cache();id=self.job()
  def bridge(*args):
   reply=self.bridge(*args)
   if args[1]=='scene_page':
    with self.cat.state() as c:c.execute("UPDATE analysis_jobs SET lease='replacement' WHERE id=?",(id,))
   return reply
  with patch.object(scenes,'call',side_effect=bridge):scenes.step(self.cat)
  self.assertEqual(self.cache(),before)
 def test_source_change_mid_job_keeps_last_snapshot_and_retries(self):
  self.run_job();before=self.cache();self.job();calls=0
  def bridge(*args):
   nonlocal calls
   reply=self.bridge(*args)
   if args[1]=='scene_page':
    calls+=1
    if calls==2:reply['stamp']='b'*64
   return reply
  with patch.object(scenes,'call',side_effect=bridge),self.assertRaises(NativeUnavailable):scenes.step(self.cat)
  self.assertEqual(self.cache(),before)
 def test_bad_page_and_duplicate_photos_cannot_replace_cache(self):
  self.run_job();before=self.cache();self.job()
  def bridge(*args):
   reply=self.bridge(*args)
   if args[1]=='scene_page':reply['items']=[self.members[0],self.members[0]]
   return reply
  with patch.object(scenes,'call',side_effect=bridge),self.assertRaises(NativeUnavailable):scenes.step(self.cat)
  self.assertEqual(self.cache(),before)
 def test_visibility_versions_exclusion_and_incarnation_checked_on_every_read(self):
  self.run_job()
  with self.cat.db('one',True) as c:c.execute('INSERT INTO fusion_photo_state(file_id,hidden) VALUES(1,1)')
  self.assertEqual(scenes.albums(self.cat)[0]['photo_count'],1)
  with self.cat.db('one',True) as c:c.execute("UPDATE fusion_file_incarnations SET token='00000000000000000000000000000000' WHERE file_id=2")
  self.assertEqual(scenes.albums(self.cat)[0]['photo_count'],0)
  with self.cat.db('one',True) as c:c.execute('UPDATE afolders SET is_excluded_from_search=1')
  self.assertTrue(all(not a['cover_photos'] for a in scenes.albums(self.cat)))
 def test_nonvisual_changes_keep_classification_but_changed_vector_or_source_is_invalid(self):
  self.run_job()
  with self.cat.db('one',True) as c:c.execute("UPDATE afiles SET comments='edited',is_favorite=1")
  self.assertEqual(scenes.albums(self.cat)[0]['photo_count'],2)
  with self.cat.db('one',True) as c:c.execute('UPDATE afiles SET embeds=? WHERE id=1',(struct.pack('<ff',.2,.8),))
  self.assertEqual(scenes.albums(self.cat)[0]['photo_count'],1)
  with self.cat.db('one',True) as c:c.execute('UPDATE afiles SET modified_at=11 WHERE id=2')
  self.assertEqual(scenes.albums(self.cat)[0]['photo_count'],0)
 def test_no_new_automatic_job_until_native_source_changes_and_pause_is_respected(self):
  self.run_job()
  with patch.object(scenes,'call',side_effect=self.bridge):scenes.automatic(self.cat,1)
  with self.cat.state() as c:self.assertEqual(c.execute('SELECT count(*) FROM analysis_jobs').fetchone()[0],1)
  self.stamp='b'*64
  with patch.object(scenes,'call',side_effect=self.bridge):scenes.automatic(self.cat,1)
  with self.cat.state() as c:id=c.execute('SELECT max(id) FROM analysis_jobs').fetchone()[0]
  analysis.cancel(self.cat,id,{'one'})
  with patch.object(scenes,'call',side_effect=AssertionError('paused native call')):scenes.automatic(self.cat,1)
 def test_source_counter_ignores_bookkeeping_but_tracks_visual_and_scope_changes(self):
  def counter():
   with self.cat.db('one') as c:return c.execute('SELECT value FROM fusion_scene_revision WHERE id=1').fetchone()[0]
  before=counter()
  with self.cat.db('one',True) as c:
   c.execute('UPDATE albums SET indexed=COALESCE(indexed,0)+1,last_scan_time=100')
   c.execute("UPDATE afiles SET comments='edited',is_favorite=1,last_scan_time=100,embeds=embeds,size=size")
   c.execute('UPDATE afolders SET modified_at=100,is_excluded_from_search=is_excluded_from_search')
  self.assertEqual(before,counter())
  with self.cat.db('one',True) as c:c.execute('UPDATE afiles SET embeds=? WHERE id=1',(struct.pack('<ff',.2,.9),))
  self.assertEqual(before+1,counter())
  with self.cat.db('one',True) as c:c.execute('UPDATE afolders SET is_excluded_from_search=1')
  self.assertEqual(before+2,counter())
 def test_source_counter_schema_repeat_preserves_generation_and_original_vectors(self):
  with self.cat.db('one',True) as c:
   before=tuple(c.execute('SELECT generation,value FROM fusion_scene_revision').fetchone())
   photos=[tuple(row) for row in c.execute('SELECT id,embeds,size,modified_at FROM afiles ORDER BY id')]
   c.executescript(Path(scenes.__file__).with_name('fusion_scene_revision.sql').read_text(encoding='utf-8'))
   self.assertEqual(before,tuple(c.execute('SELECT generation,value FROM fusion_scene_revision').fetchone()))
   self.assertEqual(photos,[tuple(row) for row in c.execute('SELECT id,embeds,size,modified_at FROM afiles ORDER BY id')])

if __name__=='__main__':unittest.main()
