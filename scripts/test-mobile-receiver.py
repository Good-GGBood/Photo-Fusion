"""Real HTTP + shipped Rust helper integration; generated fixtures, no phone access."""
from pathlib import Path
import hashlib
import io
import json
import os
import socket
import struct
import subprocess
import time
import unittest
import uuid
import urllib.error
import urllib.request
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
# Embedded Windows Python needs a short spelling in deep checkout paths.
WORK_ROOT = ROOT
if os.name == 'nt':
    import ctypes
    buffer = ctypes.create_unicode_buffer(32768)
    assert ctypes.windll.kernel32.GetShortPathNameW(str(ROOT), buffer, len(buffer))
    assert os.path.samefile(ROOT, buffer.value)
    WORK_ROOT = Path(buffer.value)
WORK = WORK_ROOT / 'work' / ('receiver-' + uuid.uuid4().hex[:8])
TOKEN = 'b' * 64
DEVICE = str(uuid.uuid4())


class ReceiverTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        WORK.mkdir(parents=True)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0)); cls.port = sock.getsockname()[1]
        cls.base = f'http://127.0.0.1:{cls.port}'
        config = {'host': '127.0.0.1', 'port': cls.port, 'token': TOKEN,
                  'target': str(WORK / 'originals'), 'work': str(WORK / 'jobs'),
                  'helper': str(ROOT / 'src-tauri/resources/mobile/fusion-usb.exe'), 'libraryId': 'default'}
        path = WORK / 'config.json'; path.write_text(json.dumps(config), encoding='utf-8')
        cls.log = (WORK / 'server.log').open('wb')
        cls.process = subprocess.Popen([str(ROOT / 'src-tauri/resources/mobile/python/python.exe'), '-B',
            str(ROOT / 'src-tauri/resources/mobile/photo_fusion_receiver.py'), '--config', str(path)],
            stdout=cls.log, stderr=cls.log, creationflags=subprocess.CREATE_NO_WINDOW)
        for _ in range(80):
            try:
                if cls.request('/health', token=False)[0] == 200: break
            except OSError: time.sleep(.1)
        else: raise RuntimeError('Receiver failed to start')
        raw = io.BytesIO(); Image.new('RGB', (160, 120), (32, 119, 94)).save(raw, format='JPEG')
        cls.jpeg = raw.getvalue()
        identifier = str(uuid.uuid4())
        maker = b'Apple iOS\0\0\0MM' + struct.pack('>H', 1) + struct.pack('>HHII', 17, 2, 37, 28) + identifier.encode() + b'\0'
        # Synthetic opaque APP15 carrying the audit structure; not a claim of a
        # real PhotoKit export. The JPEG remains decodable and the MOV is real.
        cls.live = cls.jpeg[:2] + b'\xff\xef' + struct.pack('>H', len(maker) + 2) + maker + cls.jpeg[2:]
        movie = WORK / 'IMG_0090.MOV'
        subprocess.run([str(ROOT / 'src-tauri/resources/ffmpeg/ffmpeg-x86_64-pc-windows-msvc.exe'),
            '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=green:s=160x120:d=0.3',
            '-c:v', 'libx264', '-metadata', 'com.apple.quicktime.content.identifier=' + identifier,
            '-movflags', 'use_metadata_tags', str(movie)], check=True, creationflags=subprocess.CREATE_NO_WINDOW)
        cls.resources = {'IMG_0090.JPG': cls.live, 'IMG_0090.MOV': movie.read_bytes(), 'IMG_0090.AAE': b'<?xml version="1.0"?><plist><dict/></plist>'}

    @classmethod
    def tearDownClass(cls):
        cls.process.terminate(); cls.process.wait(10); cls.log.close()

    @classmethod
    def request(cls, path, method='GET', body=None, token=True, headers=None):
        fields = {'Authorization': 'Bearer ' + TOKEN} if token else {}
        if isinstance(body, dict): body = json.dumps(body).encode(); fields['Content-Type'] = 'application/json'
        fields.update(headers or {})
        request = urllib.request.Request(cls.base + path, data=body, method=method, headers=fields)
        try: response = urllib.request.urlopen(request, timeout=30)
        except urllib.error.HTTPError as error: response = error
        with response: return response.status, json.loads(response.read())

    def create(self, resources, platform='ios'):
        manifest = {'deviceId': DEVICE, 'platform': platform, 'files': [
            {'name': name, 'size': len(data), 'sha256': hashlib.sha256(data).hexdigest()} for name, data in resources.items()]}
        code, job = self.request('/v1/jobs', 'POST', manifest); self.assertEqual(code, 201, job)
        return job

    def upload(self, job, index, data, expected=None):
        return self.request(f'/v1/jobs/{job["id"]}/files/{index}', 'PUT', data,
            headers={'X-Content-SHA256': hashlib.sha256(expected if expected is not None else data).hexdigest()})

    def finish(self, job):
        code, result = self.request(f'/v1/jobs/{job["id"]}/complete', 'POST'); self.assertIn(code, (200, 202), result)
        deadline = time.time() + 45
        while result['state'] == 'importing' and time.time() < deadline:
            time.sleep(.2); _, result = self.request(f'/v1/jobs/{job["id"]}')
        self.assertIn(result['state'], ('done', 'issues'), result)
        return result, json.loads((WORK / 'jobs' / job['id'] / 'job.json').read_text(encoding='utf-8'))['result']

    def test_01_auth_and_unsafe_names(self):
        self.assertEqual(self.request('/v1/jobs', 'POST', {}, token=False)[0], 401)
        for name in ('../escape.jpg', 'CON.JPG', 'same.jpg:secret'):
            body = {'deviceId': DEVICE, 'platform': 'android', 'files': [{'name': name, 'size': 1, 'sha256': 'a'*64}]}
            self.assertEqual(self.request('/v1/jobs', 'POST', body)[0], 400)

    def test_02_sha_failure_and_same_job_retry(self):
        job = self.create({'retry.jpg': self.jpeg}, 'android')
        wrong = bytearray(self.jpeg); wrong[-5] ^= 1
        self.assertEqual(self.upload(job, 0, bytes(wrong), self.jpeg)[0], 400)
        _, status = self.request(f'/v1/jobs/{job["id"]}')
        self.assertFalse(status['files'][0]['received']); self.assertTrue(status['files'][0]['error'])
        self.assertEqual(self.request(f'/v1/jobs/{job["id"]}/complete', 'POST')[0], 409)
        self.assertEqual(self.upload(job, 0, self.jpeg)[0], 200)
        final, report = self.finish(job); self.assertEqual(final['state'], 'done'); self.assertEqual(report['copied'], 1)

    def test_03_live_group_and_repeat(self):
        first_destinations = []
        for repeat in range(2):
            job = self.create(self.resources)
            for index, data in enumerate(self.resources.values()): self.assertEqual(self.upload(job, index, data)[0], 200)
            final, report = self.finish(job)
            self.assertEqual(final['state'], 'done', final)
            self.assertEqual(report['copied' if repeat == 0 else 'duplicate'], 3)
            for item in report['items']:
                file = Path(item['destination']); self.assertEqual(file.read_bytes(), self.resources[file.name])
                self.assertEqual(item['sha256'], hashlib.sha256(file.read_bytes()).hexdigest())
                if not repeat: first_destinations.append(str(file))
            if repeat == 0:
                (ROOT / 'work/receiver-fixture.json').write_text(json.dumps({'target': report['target'], 'files': first_destinations}), encoding='utf-8')

    def test_04_conflict_keeps_old_group(self):
        modified = dict(self.resources); modified['IMG_0090.AAE'] += b'\n<!--new adjustment-->'
        job = self.create(modified)
        for index, data in enumerate(modified.values()): self.assertEqual(self.upload(job, index, data)[0], 200)
        _, report = self.finish(job); self.assertEqual(report['copied'], 3)
        old = json.loads((ROOT / 'work/receiver-fixture.json').read_text(encoding='utf-8'))
        self.assertEqual(Path(old['files'][0]).parent, Path(old['files'][1]).parent)
        for file in old['files']: self.assertEqual(Path(file).read_bytes(), self.resources[Path(file).name])
        self.assertNotEqual(Path(report['items'][0]['destination']).parent, Path(old['files'][0]).parent)

    def test_05_missing_companion_visible(self):
        job = self.create({'IMG_0999.JPG': self.live}); self.assertEqual(self.upload(job, 0, self.live)[0], 200)
        final, _ = self.finish(job); self.assertEqual(final['state'], 'issues'); self.assertTrue(final['livePhotoIssues'])

    def test_06_cancel_and_partial_socket(self):
        job = self.create({'interrupted.jpg': self.jpeg}, 'android')
        with socket.create_connection(('127.0.0.1', self.port)) as connection:
            headers = f'PUT /v1/jobs/{job["id"]}/files/0 HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {TOKEN}\r\nContent-Length: {len(self.jpeg)}\r\nX-Content-SHA256: {hashlib.sha256(self.jpeg).hexdigest()}\r\n\r\n'
            connection.sendall(headers.encode() + self.jpeg[:64]); connection.shutdown(socket.SHUT_WR)
            self.assertIn(b'400', connection.recv(4096))
        _, result = self.request(f'/v1/jobs/{job["id"]}')
        self.assertFalse(result['files'][0]['received']); self.assertTrue(result['error'])
        self.assertEqual(self.request(f'/v1/jobs/{job["id"]}/cancel', 'POST')[1]['state'], 'cancelled')
        self.assertEqual(self.upload(job, 0, self.jpeg)[0], 400)

    def test_07_android_embedded_bytes_preserved(self):
        motion = self.jpeg + b'\x00\x00\x00\x18ftypmp42' + os.urandom(4096)
        job = self.create({'MVIMG_TEST.jpg': motion}, 'android'); self.assertEqual(self.upload(job, 0, motion)[0], 200)
        final, report = self.finish(job); self.assertEqual(final['state'], 'done')
        self.assertEqual(Path(report['items'][0]['destination']).read_bytes(), motion)


if __name__ == '__main__': unittest.main(verbosity=2)
