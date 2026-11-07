"""Authenticated, byte-preserving selected-file inbox for Photo Fusion.

Uses the bundled Python and the existing verified import engine. No phone scan,
no transcoding, no execution of received files. LibrePhotos reads the published
inbox separately. Secrets are read only from the local private config file.
"""
import argparse
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

MAX_TOTAL = 20 * 1024**3
MAX_FILES = 300


def save(path, value):
    temp = path.with_suffix('.tmp')
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    os.replace(temp, path)


class Store:
    def __init__(self, config):
        self.config = config
        self.root = Path(config['work']).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.processes = {}
        self.import_lock = threading.Lock()
        for path in self.root.glob('*/job.json'):
            job = json.loads(path.read_text(encoding='utf-8'))
            if job['state'] in ('importing', 'receiving'):
                job['state'] = 'interrupted'
                job['error'] = '接收进程被中断；已发布原件保留，请重新选择本批资源整文件重试。'
                save(path, job)

    def folder(self, identity):
        identity = str(uuid.UUID(identity))
        return self.root / identity

    def read(self, identity):
        return json.loads((self.folder(identity) / 'job.json').read_text(encoding='utf-8'))

    def write(self, job):
        save(self.folder(job['id']) / 'job.json', job)

    def summary(self, job):
        result = job.get('result') or {}
        return {'id': job['id'], 'state': job['state'], 'files': [
            {k: f.get(k) for k in ('name', 'size', 'sha256', 'received', 'error')} for f in job['files']],
            'error': job.get('error'), 'progress': job.get('progress'),
            'copied': result.get('copied', 0), 'duplicate': result.get('duplicate', 0),
            'failed': result.get('failed', 0), 'pending': result.get('pending', 0),
            'issues': result.get('issues', []), 'livePhotoIssues': result.get('livePhotoIssues', []),
            'coverage': '仅校验本次明确选择并发送的文件，不代表整部手机或云端资源完整。'}

    def create(self, body):
        device = str(uuid.UUID(body['deviceId']))
        platform = body.get('platform')
        if platform not in ('ios', 'android'):
            raise ValueError('设备平台必须为 ios 或 android')
        incoming = body.get('files')
        if not isinstance(incoming, list) or not 1 <= len(incoming) <= MAX_FILES:
            raise ValueError(f'每批请选择 1 至 {MAX_FILES} 个原始文件')
        files = []
        names = set()
        total = 0
        for index, resource in enumerate(incoming):
            name, size, digest = resource['name'], resource['size'], resource['sha256']
            if not isinstance(name, str) or not 1 <= len(name) <= 180 or re.search(r'[<>:"/\\|?*\x00-\x1f]', name) or name[-1] in '. ' or name in ('.', '..'):
                raise ValueError('文件名不适合 Windows 原样保存')
            if name.casefold() in names or name.split('.')[0].upper() in {'CON', 'PRN', 'AUX', 'NUL', *(f'COM{i}' for i in range(1,10)), *(f'LPT{i}' for i in range(1,10))}:
                raise ValueError('同批文件名重复或为 Windows 保留名，请分批选择')
            names.add(name.casefold())
            if type(size) is not int or size <= 0 or size > MAX_TOTAL or not isinstance(digest, str) or not re.fullmatch('[0-9a-f]{64}', digest):
                raise ValueError('文件长度或发送端 SHA-256 无效')
            stem = Path(name).stem
            if name.lower().endswith(('.xmp', '.json', '.xml')):
                stem = Path(stem).stem
            stem = re.sub(r'^IMG_E', 'IMG_', stem, flags=re.I).casefold()
            group = hashlib.sha256(stem.encode()).hexdigest()[:16]
            files.append({'id': str(index), 'name': name, 'size': size, 'sha256': digest, 'path': f'resources/{group}/{name}', 'received': False})
            total += size
        target = Path(self.config['target'])
        target.mkdir(parents=True, exist_ok=True)
        if total > MAX_TOTAL or shutil.disk_usage(target).free < total * 2 + 512 * 1024**2:
            raise ValueError('本批资源过大或磁盘剩余空间不足，请分批导入')
        job = {'id': str(uuid.uuid4()), 'deviceId': device, 'platform': platform, 'files': files,
               'state': 'receiving', 'createdAt': int(time.time()), 'libraryId': self.config.get('libraryId'), 'inboxTarget': self.config['target'], 'result': None}
        folder = self.folder(job['id'])
        (folder / 'source').mkdir(parents=True)
        (folder / 'parts').mkdir()
        self.write(job)
        return job

    def publish(self, identity):
        try:
            with self.import_lock:
                with self.lock:
                    job = self.read(identity)
                    if job['state'] == 'cancelled': return
                folder = self.folder(identity)
                request = {'op': 'local-import', 'device': {'id': 'network:' + job['deviceId'], 'channel': 'iphone' if job['platform'] == 'ios' else 'android', 'name': '网络原片投递', 'transportId': str(folder / 'source')},
                           'roots': ['resources'], 'jobId': identity, 'target': self.config['target'], 'cancelFile': str(folder / 'cancel')}
                flags = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0
                child = subprocess.Popen([self.config['helper']], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=flags)
                self.processes[identity] = child
                child.stdin.write(json.dumps(request).encode('utf-8'))
                child.stdin.close()
                result = None
                for line in child.stdout:
                    message = json.loads(line)
                    with self.lock:
                        job = self.read(identity)
                        if message['type'] == 'progress': job['progress'] = message['data']
                        elif message['type'] == 'result': result = message['data']
                        elif message['type'] == 'error': job['error'] = message['data'].get('message')
                        self.write(job)
                code = child.wait()
                with self.lock:
                    job = self.read(identity)
                    if job['state'] == 'cancelled': return
                    if code != 0 or result is None:
                        job['state'] = 'failed'
                        job['error'] = job.get('error') or '原片校验/发布进程失败；源文件与暂存文件保留，请重试。'
                    else:
                        job['result'] = result
                        job['state'] = 'done' if result.get('phase') == 'verified' else 'issues'
                    self.write(job)
        except Exception as error:
            with self.lock:
                job = self.read(identity)
                if job['state'] != 'cancelled':
                    job['state'] = 'failed'; job['error'] = str(error); self.write(job)
        finally:
            self.processes.pop(identity, None)


class Handler(BaseHTTPRequestHandler):
    server_version = 'PhotoFusionReceiver/0.6.0'
    def log_message(self, *_args): pass
    def setup(self):
        super().setup()
        self.connection.settimeout(20)

    def response(self, value, status=200):
        data = json.dumps(value, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Connection', 'close')
        self.end_headers(); self.wfile.write(data)
        self.close_connection = True

    def body(self):
        length = int(self.headers.get('Content-Length', '-1'))
        if not 0 < length <= 1024**2: raise ValueError('请求清单长度无效')
        return json.loads(self.rfile.read(length))

    def route(self, method):
        store = self.server.store
        parts = urlsplit(self.path).path.strip('/').split('/')
        if method == 'GET' and parts == ['health']:
            return self.response({'service': 'photo-fusion-receiver', 'version': '0.6.0', 'authenticationRequired': True})
        supplied = self.headers.get('Authorization', '')
        if not hmac.compare_digest(supplied.encode(), ('Bearer ' + store.config['token']).encode()):
            return self.response({'error': '投递码无效，请在桌面端获取并在手机重新连接。'}, 401)
        if method == 'POST' and parts == ['v1', 'jobs']:
            with store.lock: job = store.create(self.body())
            return self.response(store.summary(job), 201)
        if len(parts) < 3 or parts[:2] != ['v1', 'jobs']:
            return self.response({'error': '接口不存在'}, 404)
        identity = str(uuid.UUID(parts[2]))
        with store.lock: job = store.read(identity)
        if method == 'GET' and len(parts) == 3:
            return self.response(store.summary(job))
        if method == 'PUT' and len(parts) == 5 and parts[3] == 'files':
            return self.receive(store, identity, parts[4])
        if method == 'POST' and len(parts) == 4 and parts[3] == 'complete':
            with store.lock:
                job = store.read(identity)
                if job['state'] in ('done', 'issues', 'importing'):
                    return self.response(store.summary(job))
                if job['state'] != 'receiving' or not all(f['received'] for f in job['files']):
                    return self.response({'error': '仍有未接收或校验失败的文件；请重试本批资源。'}, 409)
                job['state'] = 'importing'; store.write(job)
            threading.Thread(target=store.publish, args=(identity,), daemon=True).start()
            return self.response(store.summary(job), 202)
        if method == 'POST' and len(parts) == 4 and parts[3] == 'cancel':
            with store.lock:
                job = store.read(identity)
                if job['state'] not in ('done', 'issues'):
                    (store.folder(identity) / 'cancel').touch()
                    job['state'] = 'cancelled'; store.write(job)
            return self.response(store.summary(job))
        return self.response({'error': '接口不存在'}, 404)

    def receive(self, store, identity, resource_id):
        # A per-job reservation blocks two writers for the same resource. Other
        # requests (status/cancel) continue while bytes are being read.
        with store.lock:
            job = store.read(identity)
            if job['state'] != 'receiving': raise ValueError('任务不能继续接收文件，请新建一批重试')
            resource = next((f for f in job['files'] if f['id'] == resource_id), None)
            if resource is None: raise ValueError('资源编号无效')
            folder = store.folder(identity)
            reservation = folder / 'parts' / (resource_id + '.lock')
            try: handle = reservation.open('x')
            except FileExistsError: raise ValueError('此资源正在接收，请等待当前请求结束')
        try:
            if int(self.headers.get('Content-Length', '-1')) != resource['size']:
                raise ValueError('传输长度与清单不一致')
            if self.headers.get('X-Content-SHA256') != resource['sha256']:
                raise ValueError('传输校验与清单不一致')
            partial = folder / 'parts' / (resource_id + '.partial')
            digest = hashlib.sha256(); remaining = resource['size']
            with partial.open('wb') as output:
                while remaining:
                    if (folder / 'cancel').exists(): raise ValueError('投递已取消')
                    block = self.rfile.read(min(256*1024, remaining))
                    if not block: raise ValueError('连接中断，文件未接收完整')
                    output.write(block); digest.update(block); remaining -= len(block)
                output.flush(); os.fsync(output.fileno())
            if digest.hexdigest() != resource['sha256']: raise ValueError('接收 SHA-256 与发送端不一致，请重试')
            with partial.open('rb') as input_file:
                if hashlib.file_digest(input_file, 'sha256').hexdigest() != resource['sha256']:
                    raise ValueError('暂存文件回读 SHA-256 不一致')
            target = folder / 'source' / resource['path']
            target.parent.mkdir(parents=True, exist_ok=True)
            with store.lock:
                job = store.read(identity)
                if job['state'] != 'receiving': raise ValueError('投递已取消')
                os.replace(partial, target)
                job['files'][int(resource_id)]['received'] = True
                job['files'][int(resource_id)].pop('error', None)
                job.pop('error', None); store.write(job)
            self.response({'id': resource_id, 'sha256': digest.hexdigest(), 'bytes': resource['size']})
        except Exception as error:
            with store.lock:
                job = store.read(identity)
                job['files'][int(resource_id)]['error'] = str(error)
                job['error'] = str(error); store.write(job)
            raise
        finally:
            handle.close(); reservation.unlink(missing_ok=True)

    def dispatch(self, method):
        try: self.route(method)
        except (ValueError, KeyError, TypeError, StopIteration) as error:
            try: self.response({'error': str(error)}, 400)
            except (OSError, socket.timeout): pass
        except FileNotFoundError:
            try: self.response({'error': '投递任务不存在'}, 404)
            except OSError: pass
        except Exception:
            try: self.response({'error': '接收服务遇到错误；暂存和原片保留，请查看桌面任务并重试。'}, 500)
            except OSError: pass
    def do_GET(self): self.dispatch('GET')
    def do_POST(self): self.dispatch('POST')
    def do_PUT(self): self.dispatch('PUT')


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--config', required=True)
    args = parser.parse_args()
    config = json.loads(Path(args.config).read_text(encoding='utf-8'))
    if not re.fullmatch('[0-9a-f]{64}', config['token']): raise ValueError('投递密钥无效')
    # Resolve the shipped engine beside this receiver, including after moving
    # a portable installation. Never execute a path supplied by an HTTP client.
    helper = Path(__file__).resolve().with_name('fusion-usb.exe')
    if not helper.is_file(): raise FileNotFoundError('缺少配套原片校验组件')
    config['helper'] = str(helper)
    server = ThreadingHTTPServer((config['host'], int(config['port'])), Handler)
    server.daemon_threads = True; server.store = Store(config)
    server.serve_forever(poll_interval=0.5)


if __name__ == '__main__': main()
