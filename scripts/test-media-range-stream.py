"""Pinned Django stream lifetime and empty/invalid source checks."""
from pathlib import Path
import builtins,hashlib,os,sys,tempfile,unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'deployment/librephotos'))
from unittest.mock import patch
from django.conf import settings
if not settings.configured:
 settings.configure(DEFAULT_CHARSET='utf-8')
from django.test import RequestFactory
from fusion_file_plan import FileOperationError
import fusion_share_media as media

class RangeStream(unittest.TestCase):
 def setUp(self):
  root=ROOT/'work/phase5/media-range-stream';root.mkdir(parents=True,exist_ok=True)
  self.directory=tempfile.TemporaryDirectory(prefix='stream-',dir=root);self.root=Path(self.directory.name);assert self.root.resolve().is_relative_to(root.resolve());self.path=self.root/'bytes.bin';self.path.write_bytes(b'0123456789');self.factory=RequestFactory()
 def tearDown(self):
  assert self.root.resolve().is_relative_to((ROOT/'work/phase5/media-range-stream').resolve());self.directory.cleanup()
 def request(self,header=None):return self.factory.get('/generated',**({'HTTP_RANGE':header} if header else {}))
 def test_close_before_iteration_releases_file(self):
  opened=[]
  def track(*args,**kwargs):
   handle=builtins.open(*args,**kwargs);opened.append(handle);return handle
  with patch.object(media,'open',side_effect=track,create=True):
   response=media.stream(self.request(),self.path,mime='video/mp4');self.assertFalse(opened[0].closed);response.close();self.assertTrue(opened[0].closed)
 def test_partial_iteration_and_close_releases_file(self):
  opened=[]
  def track(*args,**kwargs):
   handle=builtins.open(*args,**kwargs);opened.append(handle);return handle
  with patch.object(media,'open',side_effect=track,create=True):
   response=media.stream(self.request('Bytes=-4'),self.path,mime='video/mp4');self.assertEqual(next(iter(response.streaming_content)),b'6789');response.close();self.assertTrue(opened[0].closed)
 def test_empty_file_preserves_host_behavior_but_share_remains_strict(self):
  empty=self.root/'empty';empty.write_bytes(b'')
  with self.assertRaises(FileOperationError):media.stream(self.request(),empty)
  response=media.stream(self.request(),empty,allow_empty=True);self.assertEqual((response.status_code,response['Content-Length'],b''.join(response.streaming_content)),(200,'0',b''));response.close()
  response=media.stream(self.request('bytes=0-0'),empty,allow_empty=True);self.assertEqual((response.status_code,response['Content-Range']),(416,'bytes */0'));response.close()
 def test_negative_or_past_end_offset_cannot_expose_unrelated_bytes(self):
  for offset in (-1,11):
   with self.subTest(offset=offset),self.assertRaises(FileOperationError):media.stream(self.request(),self.path,offset=offset,allow_empty=True)
 def test_invalid_and_unsatisfiable_ranges_do_not_leak_handles(self):
  opened=[]
  def track(*args,**kwargs):
   handle=builtins.open(*args,**kwargs);opened.append(handle);return handle
  with patch.object(media,'open',side_effect=track,create=True):
   with self.assertRaises(ValueError):media.stream(self.request('bytes=0-1,3-5'),self.path)
   self.assertTrue(opened[-1].closed)
   with self.assertRaises(ValueError):media.stream(self.request('bytes='+'9'*5000+'-'),self.path)
   self.assertTrue(opened[-1].closed)
   response=media.stream(self.request('bytes=-0'),self.path);self.assertEqual((response.status_code,response['Content-Range']),(416,'bytes */10'));self.assertTrue(opened[-1].closed);response.close()
 def test_explicit_video_length_limits_full_and_ranged_responses(self):
  cases=[(None,200,'4',None,b'2345'),('bytes=1-2',206,'2','bytes 1-2/4',b'34'),('bytes=-2',206,'2','bytes 2-3/4',b'45'),('bytes=3-',206,'1','bytes 3-3/4',b'5')]
  for header,status,length,content_range,expected in cases:
   with self.subTest(header=header):
    response=media.stream(self.request(header),self.path,offset=2,length=4,mime='video/mp4')
    self.assertEqual((response.status_code,response['Content-Length'],response.get('Content-Range'),b''.join(response.streaming_content)),(status,length,content_range,expected));response.close()
  response=media.stream(self.request('bytes=4-'),self.path,offset=2,length=4)
  self.assertEqual((response.status_code,response['Content-Range']),(416,'bytes */4'));response.close()
 def test_invalid_explicit_lengths_close_handle_without_exposing_bytes(self):
  opened=[]
  def track(*args,**kwargs):
   handle=builtins.open(*args,**kwargs);opened.append(handle);return handle
  with patch.object(media,'open',side_effect=track,create=True):
   for length in (0,-1,9,True,'4'):
    with self.subTest(length=length),self.assertRaises(FileOperationError):media.stream(self.request(),self.path,offset=2,length=length)
    self.assertTrue(opened[-1].closed)
 def test_verified_range_rejects_old_or_invalid_digest(self):
  expected=hashlib.sha256(b'0123456789').hexdigest()
  response=media.stream(self.request('bytes=-2'),self.path,offset=2,length=4,expected_sha256=expected)
  self.assertEqual((response.status_code,response['Content-Range'],b''.join(response.streaming_content)),(206,'bytes 2-3/4',b'45'));response.close()
  before=self.path.stat();self.path.write_bytes(b'012345678X');os.utime(self.path,ns=(before.st_atime_ns,before.st_mtime_ns))
  opened=[]
  def track(*args,**kwargs):
   handle=builtins.open(*args,**kwargs);opened.append(handle);return handle
  with patch.object(media,'open',side_effect=track,create=True):
   for digest in (expected,'invalid'):
    with self.subTest(digest=digest),self.assertRaises(FileOperationError):media.stream(self.request(),self.path,offset=2,length=4,expected_sha256=digest)
    self.assertTrue(opened[-1].closed)
 def test_version_two_requires_digest_and_length(self):
  digest=hashlib.sha256(b'0123456789').hexdigest()
  self.assertEqual(media.motion_digest(dict(motion_photo_detector_version=2,motion_photo_length=4,motion_photo_source_sha256=digest)),digest)
  self.assertIsNone(media.motion_digest(dict(motion_photo_detector_version=None)))
  for p in (dict(motion_photo_detector_version=2,motion_photo_length=4),dict(motion_photo_detector_version=2,motion_photo_source_sha256=digest)):
   with self.assertRaises(FileOperationError):media.motion_digest(p)

if __name__=='__main__':unittest.main(verbosity=2)
