"""Exercise the bundled standalone startup backup on a synthetic, old database."""

import argparse
from contextlib import closing
import hashlib
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "mobile-client/apps/backend/scripts"))
import smoke_standalone as smoke


def migration_count(path):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        assert db.execute("pragma integrity_check").fetchall() == [("ok",)]
        assert db.execute("select note from fusion_backup_check").fetchall() == [("升级测试",)]
        return db.execute("select count(*) from django_migrations").fetchone()[0]


def test_upgrade(runtime, scratch):
    photos, data = scratch / "photos", scratch / "data"
    photos.mkdir()
    data.mkdir()
    exe = runtime / "librephotos.exe"
    allowed = {"SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "SYSTEMDRIVE", "PROGRAMDATA",
               "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "PROGRAMFILES", "PROGRAMFILES(X86)"}
    base = {k: v for k, v in os.environ.items() if k.upper() in allowed}
    for key in ("TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA"):
        path = scratch / key
        path.mkdir()
        base[key] = str(path)
    base["PATH"] = os.pathsep.join((str(runtime), str(Path(os.environ["SYSTEMROOT"]) / "System32")))
    ports = dict(zip(smoke.SERVICES, smoke.free_ports(len(smoke.SERVICES)), strict=True))
    env = smoke.app_environment(base, ports)
    env.update(DJANGO_SETTINGS_MODULE="fusion_settings", PYTHONDONTWRITEBYTECODE="1")

    def manage(*args):
        result = subprocess.run(
            [exe, "--data-dir", data, "--photos", photos, "manage", *args],
            cwd=runtime, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            timeout=240, encoding="utf-8", errors="replace",
        )
        if result.returncode:
            raise RuntimeError(f"{args[0]} failed ({result.returncode})\n{result.stdout[-1500:]}")
        return result.stdout

    # Leave migrations pending so the same command used at startup must make a real backup.
    manage("migrate", "contenttypes", "0001", "--noinput")
    source = data / "db/librephotos.sqlite3"
    assert source.is_file()
    with closing(sqlite3.connect(source)) as db, db:
        db.execute("create table fusion_backup_check(note text)")
        db.execute("insert into fusion_backup_check values (?)", ("升级测试",))
    old = migration_count(source)
    output = manage("backup_database", "--if-pending-migrations")
    assert "pending migrations" in output
    backup, = data.rglob("librephotos-*.sqlite3")
    assert migration_count(backup) == old
    checksum = hashlib.sha256(backup.read_bytes()).digest()
    manage("migrate", "--noinput")
    new = migration_count(source)
    assert new > old
    restored = scratch / "restore.sqlite3"
    shutil.copyfile(backup, restored)
    assert migration_count(restored) == old
    output = manage("backup_database", "--if-pending-migrations")
    assert "No pending migrations" in output
    assert list(data.rglob("librephotos-*.sqlite3")) == [backup]
    assert hashlib.sha256(backup.read_bytes()).digest() == checksum
    print(f"Backup, upgrade ({old} to {new} migrations), restore and no-op restart passed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime", type=Path, default=ROOT / "src-tauri/resources/librephotos")
    args = parser.parse_args()
    work = ROOT / "work"
    work.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=work, prefix="backup-test-") as tmp:
        test_upgrade(args.runtime.resolve(), Path(tmp))
