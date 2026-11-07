"""Generated-file checks for bounded sharing preview extraction and races."""
from pathlib import Path
import hashlib,os,tempfile,unittest
from fusion_file_io import _stat_key
from fusion_share_media_jobs import copy_embedded

class MotionCopy(unittest.TestCase):
 def setUp(self):
  root=Path(__file__).resolve().parent.parent/'work/integration-phase44';root.mkdir(parents=True,exist_ok=True)
  self.directory=tempfile.TemporaryDirectory(prefix='share-copy-',dir=root);self.root=Path(self.directory.name)
  self.path=self.root/'source.jpg';self.path.write_bytes(b'IMAGE'+b'V'*(2*1024*1024)+b'TRAILER')
  self.length=2*1024*1024
  self.spec=dict(path=str(self.path),offset=5,length=self.length,stat_key=_stat_key(self.path.stat(),path=self.path),source_sha256=hashlib.file_digest(self.path.open('rb'),'sha256').hexdigest())
 def tearDown(self):
  assert self.root.resolve().is_relative_to((Path(__file__).resolve().parent.parent/'work/integration-phase44').resolve());self.directory.cleanup()
 def test_bounded_copy_excludes_still_and_trailer(self):
  dest=self.root/'video.mp4';copy_embedded(self.spec,dest,lambda:None)
  self.assertEqual(dest.read_bytes(),b'V'*self.length)
 def test_replaced_source_is_rejected_even_if_size_and_mtime_match(self):
  before=self.path.stat();old=self.root/'old.jpg';replacement=self.root/'replacement.jpg'
  replacement.write_bytes(b'IMAGE'+b'W'*self.length+b'TRAILER');os.utime(replacement,ns=(before.st_atime_ns,before.st_mtime_ns))
  self.path.rename(old);replacement.rename(self.path)
  with self.assertRaises(OSError):copy_embedded(self.spec,self.root/'video.mp4',lambda:None)
 def test_same_size_mutation_during_copy_is_rejected(self):
  changed=False
  def heartbeat():
   nonlocal changed
   if not changed:
    st=self.path.stat()
    with self.path.open('r+b') as f:f.write(b'X')
    os.utime(self.path,ns=(st.st_atime_ns,st.st_mtime_ns+2_000_000_000));changed=True
  with self.assertRaises(OSError):copy_embedded(self.spec,self.root/'video.mp4',heartbeat)
  self.assertTrue(changed)
 def test_truncated_or_missing_file_is_rejected(self):
  self.path.write_bytes(b'IMAGEV')
  with self.assertRaises(OSError):copy_embedded(self.spec,self.root/'truncated.mp4',lambda:None)
  self.path.rename(self.root/'offline.jpg')
  with self.assertRaises(OSError):copy_embedded(self.spec,self.root/'missing.mp4',lambda:None)
 def test_unread_bytes_changed_with_restored_mtime_fail_digest(self):
  changed=False
  def heartbeat():
   nonlocal changed
   if not changed:
    st=self.path.stat()
    with self.path.open('r+b') as f:f.seek(1024*1024+100);f.write(b'X')
    os.utime(self.path,ns=(st.st_atime_ns,st.st_mtime_ns));changed=True
  with self.assertRaises(OSError):copy_embedded(self.spec,self.root/'modified.mp4',heartbeat)
  self.assertTrue(changed)

if __name__=='__main__':unittest.main(verbosity=2)
