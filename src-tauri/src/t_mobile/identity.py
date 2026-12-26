"""Embedded Windows certificate helper. Only stdout's anonymous pipe carries key material."""
import ctypes as c
from ctypes import wintypes as w
import datetime as dt
import ipaddress
import os
from pathlib import Path
import sys
import uuid

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization as encoding
from cryptography.hazmat.primitives.asymmetric import ec


class Blob(c.Structure):
    _fields_ = [("size", w.DWORD), ("data", c.c_void_p)]


def dpapi(data, protect):
    library = c.WinDLL("crypt32", winmode=0x800, use_last_error=True)
    kernel = c.WinDLL("kernel32", winmode=0x800)
    call = library.CryptProtectData if protect else library.CryptUnprotectData
    src = c.create_string_buffer(data)
    source = Blob(len(data), c.addressof(src))
    target = Blob()
    try:
        # Current user, UI forbidden. Never silently replace an unreadable key.
        if not call(c.byref(source), None, None, None, None, 1, c.byref(target)):
            raise c.WinError(c.get_last_error())
        return c.string_at(target.data, target.size)
    finally:
        c.memset(src, 0, len(data))
        if target.data:
            c.memset(target.data, 0, target.size)
            kernel.LocalFree(c.c_void_p(target.data))


def der_key(key):
    return key.private_bytes(encoding.Encoding.DER, encoding.PrivateFormat.PKCS8, encoding.NoEncryption())


def load_key(path):
    if not path.exists():
        key = ec.generate_private_key(ec.SECP256R1())
        wrapped = dpapi(der_key(key), True)
        tmp = path.with_name(uuid.uuid4().hex + ".dpapi")
        try:
            with tmp.open("xb") as out:
                out.write(wrapped)
                out.flush()
                os.fsync(out.fileno())
            try:
                os.rename(tmp, path)  # Windows refuses to replace an existing key.
            except FileExistsError:
                pass
        finally:
            tmp.unlink(missing_ok=True)
    if not 32 <= path.stat().st_size <= 16384:
        raise ValueError("invalid desktop identity")
    key = encoding.load_der_private_key(dpapi(path.read_bytes(), False), None)
    if not isinstance(key, ec.EllipticCurvePrivateKey) or not isinstance(key.curve, ec.SECP256R1):
        raise ValueError("invalid desktop identity")
    return key


def issue(path, host):
    key = load_key(path)
    addr = ipaddress.IPv4Address(host)
    names = [x509.IPAddress(addr)]
    if addr.is_loopback:
        names.append(x509.IPAddress(ipaddress.IPv4Address("10.0.2.2")))  # Android emulator
    now = dt.datetime.now(dt.timezone.utc)
    subject = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "Photo Fusion Desktop")])
    cert = (
        x509.CertificateBuilder().subject_name(subject).issuer_name(subject)
        .public_key(key.public_key()).serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=15)).not_valid_after(now + dt.timedelta(days=365))
        .add_extension(x509.SubjectAlternativeName(names), critical=False)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.ExtendedKeyUsage([x509.ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .add_extension(x509.KeyUsage(True, False, False, False, False, False, False, None, None), critical=True)
        .sign(key, hashes.SHA256())
    )
    return cert.public_bytes(encoding.Encoding.DER), der_key(key)


if __name__ == "__main__":
    certificate, private = issue(Path(sys.argv[1]), sys.argv[2])
    sys.stdout.buffer.write(len(certificate).to_bytes(4, "big") + certificate + private)
