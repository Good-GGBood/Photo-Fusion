"""Use the same OS-backed per-catalog lock as Photo Fusion's native scanner.

The lock file is beside the configured management database, never an original.
Windows msvcrt locking overlaps Rust std::fs::File's LockFileEx range; POSIX
flock interoperates with Rust's flock. Releasing the process also releases it.
"""
import contextlib
import os
from pathlib import Path
import time


class FileOperationBusy(Exception):
    pass


def lock_path(database):
    return Path(str(database) + '.fileops.lock')


@contextlib.contextmanager
def exclusive(database, wait_seconds=0):
    database = Path(database)
    if not database.is_file():
        raise ValueError('图库数据库不可用，未执行文件操作')
    # r+b/a+b never truncate a catalog or an existing lock file.
    stream = open(lock_path(database), 'a+b')
    acquired = False
    try:
        deadline = time.monotonic() + wait_seconds
        while True:
            try:
                stream.seek(0)
                if os.name == 'nt':
                    import msvcrt
                    msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                acquired = True
                break
            except OSError as error:
                if time.monotonic() >= deadline:
                    raise FileOperationBusy('图库正在扫描或整理文件，请稍后重试') from error
                time.sleep(min(.1, max(0, deadline-time.monotonic())))
        yield
    finally:
        if acquired:
            stream.seek(0)
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(stream.fileno(), fcntl.LOCK_UN)
        stream.close()
