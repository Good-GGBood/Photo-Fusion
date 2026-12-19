"""Windows local-link DNS-SD for the explicitly enabled phone listener."""
import hmac
import os

import socket
import threading

SERVICE = "_photofusion._tcp.local"
_guard = threading.Lock()
_worker = None


def identity(cfg):
    """Public, stable selection hint. Never use it to authorize a request."""
    if not cfg or cfg.get("enabled") is not True or not cfg.get("secret"):
        return None
    try:
        ip = socket.inet_pton(socket.AF_INET, cfg["host"])
    except (KeyError, TypeError, OSError):
        return None
    if not (ip[0] == 10 or ip[0] == 172 and 16 <= ip[1] < 32 or ip[:2] == bytes((192, 168))):
        return None
    return hmac.digest(cfg["secret"].encode(), b"Photo Fusion LAN display id v1", "sha256").hex()[:16]


def _interface(c, host):
    # GetIpAddrTable gives us the index of the exact configured interface.
    # Zero would advertise on every network, so fail closed when it disappears.
    size = c.c_ulong()
    query = c.windll.iphlpapi.GetIpAddrTable
    if query(None, c.byref(size), False) != 122 or not 4 <= size.value <= 1048576:
        return 0
    table = c.create_string_buffer(size.value)
    if query(table, c.byref(size), False):
        return 0
    raw = table.raw
    address = socket.inet_aton(host)
    for n in range(min(int.from_bytes(raw[:4], "little"), (len(raw) - 4) // 24)):
        offset = 4 + n * 24  # MIB_IPADDRROW
        if raw[offset:offset+4] == address:
            return int.from_bytes(raw[offset+4:offset+8], "little")
    return 0


class Registration:
    """Keep the DNSAPI request and callback alive until deregistration."""
    def __init__(self, host, tag):
        import ctypes as c
        self.c = c
        index = _interface(c, host)
        if not index:
            raise OSError("Address is not assigned to a local network")
        dns = c.WinDLL("dnsapi.dll", winmode=0x800)
        self.dns = dns
        ptr, dword, word = c.c_void_p, c.c_ulong, c.c_ushort
        callback = c.WINFUNCTYPE(None, dword, ptr, ptr)

        class Request(c.Structure):
            _fields_ = [("version", dword), ("index", dword), ("instance", ptr),
                        ("callback", callback), ("context", ptr), ("credentials", ptr),
                        ("unicast", c.c_int)]

        dns.DnsServiceConstructInstance.argtypes = [
            c.c_wchar_p, c.c_wchar_p, ptr, ptr, word, word, word, dword, ptr, ptr]
        dns.DnsServiceConstructInstance.restype = ptr
        dns.DnsServiceFreeInstance.argtypes = [ptr]
        dns.DnsServiceFreeInstance.restype = None
        self.event = threading.Event()
        self.status = None

        @callback
        def complete(status, context, result):
            if result and result != self.request.instance:
                dns.DnsServiceFreeInstance(result)
            self.status = status
            self.event.set()

        ip = c.c_ulong.from_buffer_copy(socket.inet_aton(host))
        instance = dns.DnsServiceConstructInstance(
            "PhotoFusion-" + tag + "." + SERVICE, socket.gethostname().split(".")[0] + ".local",
            c.byref(ip), None, 8000, 0, 0, 1,
            (c.c_wchar_p * 1)("v"), (c.c_wchar_p * 1)("1"))
        if not instance:
            raise OSError("Cannot construct DNS-SD record")
        self.request = Request(1, index, instance, complete, None, None, 0)
        result = dns.DnsServiceRegister(c.byref(self.request), None)
        if result != 9506:  # DNS_REQUEST_PENDING
            dns.DnsServiceFreeInstance(instance)
            raise OSError(result, "DNS-SD registration unavailable")

    def close(self):
        self.event.wait()
        if not self.status:
            self.event.clear()
            if self.dns.DnsServiceDeRegister(self.c.byref(self.request), None) == 9506:
                self.event.wait()
        self.dns.DnsServiceFreeInstance(self.request.instance)
        self.request.instance = None


def _monitor(read_config, host, stop):
    registration, previous = None, None
    try:
        while not stop.is_set():
            try:
                cfg = read_config()
                tag = identity(cfg) if cfg and cfg.get("host") == host else None
            except Exception:
                tag = None
            failed = registration and registration.event.is_set() and registration.status
            if registration and (previous != tag or failed):
                registration.close()
                registration = None
            if tag and registration is None and not failed:
                try:
                    registration = Registration(host, tag)
                    previous = tag
                except (OSError, AttributeError, ImportError):
                    failed = True
            stop.wait(25 if failed else 3)
    finally:
        if registration:
            registration.close()


def start(read_config, cfg):
    """Optional discovery never blocks the HTTP worker or changes its binding."""
    global _worker
    if os.name != "nt" or not identity(cfg) or _worker is not None:
        return
    with _guard:
        if _worker is not None:
            return
        import atexit
        stop = threading.Event()
        worker = threading.Thread(target=_monitor, args=(read_config, cfg["host"], stop),
                                  daemon=True, name="phone-discovery")
        worker.start()
        _worker = worker

        def shutdown():
            stop.set()
            worker.join(2)

        atexit.register(shutdown)
