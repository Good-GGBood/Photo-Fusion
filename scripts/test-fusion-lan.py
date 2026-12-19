"""Offline DNS-SD registration policy and lifecycle checks."""
import sys
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "deployment/librephotos"))
import fusion_lan as lan

config = dict(host="192.168.1.14", enabled=True, secret="generated-test-only")
tag = lan.identity(config)
assert len(tag) == 16 and int(tag, 16)
for host in ("10.1.2.3", "172.16.0.2", "172.31.255.7", "192.168.137.1"):
    assert lan.identity(dict(config, host=host)) == tag
for host in ("0.0.0.0", "127.0.0.1", "172.32.0.1", "169.254.0.1", "224.0.0.251", "::1", "", None):
    assert not lan.identity(dict(config, host=host))
assert lan.identity(dict(config, secret="other-fixture")) != tag
assert not lan.identity(dict(config, enabled=False))

events = []
class MockRegistration:
    def __init__(self, host, marker):
        self.event = lan.threading.Event()
        events.append(("up", host, marker))

    def close(self):
        events.append(("down",))

class Stop:
    def __init__(self):
        self.n = 0

    def wait(self, timeout):
        self.n += 1

    def is_set(self):
        return self.n >= 5

steps = iter([config, config, dict(config, enabled=False),
              dict(config, host="10.0.0.8"), config])
with patch.object(lan, "Registration", MockRegistration):
    lan._monitor(lambda: next(steps), config["host"], Stop())
assert events == [("up", config["host"], tag), ("down",)] * 2
print("LAN registration policy, stable ID, disable, restart and shutdown passed")
