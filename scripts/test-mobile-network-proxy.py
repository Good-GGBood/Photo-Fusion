"""Loopback-only fault proxy for actual Android integration checks.

Never records auth headers, credentials, photo bytes or raw request bodies.
The caller supplies a state directory strictly inside this checkout's work/.
Arm one fault by atomically writing fault.json with method/path/key; after a
real upstream response it withholds that response until client cancellation or
90 seconds. Normal traffic still reaches the real isolated service.
"""
from pathlib import Path
import argparse
import http.client
import http.server
import json
import select
import socket
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--port', type=int, default=51114)
parser.add_argument('--target-port', type=int, default=51112)
parser.add_argument('--state', type=Path, required=True)
args = parser.parse_args()
state = args.state.resolve()
assert state.is_relative_to((ROOT / 'work').resolve()) and state != ROOT / 'work'
state.mkdir(parents=True, exist_ok=True)
lock = threading.Lock()
used = set()


def event(kind, **fields):
    with lock:
        with (state / 'events.jsonl').open('a', encoding='utf-8') as stream:
            stream.write(json.dumps(dict(kind=kind, at=time.time(), **fields)) + '\n')


def claim_fault(method, path):
    with lock:
        fault_file = state / 'fault.json'
        if not fault_file.exists():
            return None
        fault = json.loads(fault_file.read_text(encoding='utf-8'))
        key = fault['key']
        if key in used or fault['method'] != method or fault['path'] != path:
            return None
        used.add(key)
        return key


class Proxy(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *_):
        pass

    def handle_request(self):
        start = time.time()
        size = int(self.headers.get('Content-Length', '0'))
        body = self.rfile.read(size)
        fault = claim_fault(self.command, self.path)
        upstream = http.client.HTTPConnection('127.0.0.1', args.target_port, timeout=60)
        headers = {k: v for k, v in self.headers.items()
                   if k.lower() not in ('host', 'connection', 'transfer-encoding')}
        try:
            upstream.request(self.command, self.path, body=body, headers=headers)
            response = upstream.getresponse()
            data = response.read()
            fields = dict(method=self.command, path=self.path, status=response.status,
                          requestBytes=len(body), responseBytes=len(data))
            event('upstream', **fields)
            if fault:
                event('withheld', key=fault, **fields)
                deadline = time.monotonic() + 90
                while time.monotonic() < deadline:
                    readable, _, _ = select.select([self.connection], [], [], 0.2)
                    if readable and not self.connection.recv(1, socket.MSG_PEEK):
                        event('client_closed', key=fault, elapsedSeconds=time.time()-start)
                        return
                event('withhold_expired', key=fault)
                self.close_connection = True
                return
            self.send_response(response.status)
            for key, value in response.getheaders():
                if key.lower() not in ('connection', 'transfer-encoding', 'content-length'):
                    self.send_header(key, value)
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Connection', 'close')
            self.end_headers()
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError, TimeoutError, OSError) as error:
            event('connection_error', method=self.command, path=self.path, error=type(error).__name__)
            self.close_connection = True
        finally:
            upstream.close()

    do_GET = do_POST = do_PATCH = do_DELETE = do_PUT = handle_request


server = http.server.ThreadingHTTPServer(('127.0.0.1', args.port), Proxy)
server.daemon_threads = True
event('ready', port=args.port, targetPort=args.target_port)
print('Isolated loopback fault proxy ready; request secrets are not logged', flush=True)
server.serve_forever(poll_interval=0.2)
