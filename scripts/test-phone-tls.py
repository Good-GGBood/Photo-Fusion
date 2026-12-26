"""Windows loopback integration for the compiled Rust TLS listeners and DPAPI."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import hashlib
import http.client
import os
import socket
import ssl
import subprocess
import tempfile
import threading

from cryptography import x509
from cryptography.hazmat.primitives import serialization

ROOT = Path(__file__).resolve().parents[1]
EXE = ROOT / "work/desktop-target/release/examples/check_phone_tls.exe"
PYTHON = ROOT / "src-tauri/resources/mobile/python/python.exe"
ADDR = "127.0.0.1"


@contextmanager
def running(directory):
    worker = subprocess.Popen([EXE, PYTHON, directory], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    try:
        code = worker.stdout.readline().decode().strip()
        assert len(code) == 24, "TLS fixture failed to start"
        yield code
    finally:
        worker.stdin.close()
        worker.wait(timeout=10)
        worker.stdout.close()
        assert worker.returncode == 0


def public_cert(port):
    # Inspect the public leaf only, without sending application bytes.
    pem = ssl.get_server_certificate((ADDR, port), timeout=5)
    cert = x509.load_pem_x509_certificate(pem.encode())
    public = cert.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    return pem, hashlib.sha256(public).hexdigest()


def main():
    seen = []

    class Backend(BaseHTTPRequestHandler):
        def do_POST(self):
            data = self.rfile.read(int(self.headers["Content-Length"]))
            seen.append(self.server.server_port)
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *args):
            pass

    with tempfile.TemporaryDirectory(dir=ROOT / "work") as directory:
        with (ThreadingHTTPServer((ADDR, 18000), Backend) as gallery,
              ThreadingHTTPServer((ADDR, 18765), Backend) as receiver):
            for service in (gallery, receiver):
                threading.Thread(target=service.serve_forever, daemon=True).start()
            with running(directory) as code:
                pins = []
                for port in (8000, 8765):
                    pem, pin = public_cert(port)
                    pins.append(pin)
                    assert pin[:20].upper() == code.replace(" ", "")
                    before = len(seen)
                    with socket.create_connection((ADDR, port), 5) as client:
                        client.sendall(b"POST / HTTP/1.0\r\nContent-Length: 0\r\n\r\n")
                        try:
                            assert not client.recv(256).startswith(b"HTTP/")
                        except ConnectionResetError:
                            pass
                    assert len(seen) == before
                    for version in (ssl.TLSVersion.TLSv1_2, ssl.TLSVersion.TLSv1_3):
                        trusted = ssl.create_default_context(cadata=pem)
                        trusted.minimum_version = trusted.maximum_version = version
                        client = http.client.HTTPSConnection(ADDR,port,context=trusted,timeout=6)
                        payload = os.urandom(1048576)
                        client.request("POST", "/fixture", body=payload)
                        response = client.getresponse()
                        assert response.status == 200 and response.read() == payload
                        client.close()
                assert pins[0] == pins[1]
                assert seen == [18000, 18000, 18765, 18765]
            with running(directory) as again:
                assert code == again and public_cert(8000)[1] == pins[0]
            with tempfile.TemporaryDirectory(dir=directory) as other:
                with running(other) as changed:
                    assert code != changed
                    try:
                        http.client.HTTPSConnection(ADDR,8000,context=trusted,timeout=5).connect()
                    except ssl.SSLCertVerificationError:
                        pass
                    else:
                        raise AssertionError("unrelated identity accepted")
            protected = Path(directory) / "phone-tls-v1.dpapi"
            assert protected.is_file() and len(list(Path(directory).iterdir())) == 1
            gallery.shutdown()
            receiver.shutdown()
    print("PASS: both ports, HTTPS 1 MiB round trips TLS 1.2/1.3, no plaintext forwarding, stable SPKI, distinct identity rejected")


if __name__ == "__main__":
    main()
