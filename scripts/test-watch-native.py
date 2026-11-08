"""Exercise the real watchfiles backend on a generated temporary directory."""
from pathlib import Path
import sys
import tempfile
import time

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / 'deployment/librephotos'))
from fusion_watch import Hints, key


def wait_for(predicate, label):
    until = time.monotonic() + 20
    while time.monotonic() < until:
        result = predicate()
        if result:
            return result
        time.sleep(.05)
    raise AssertionError(f'timed out: {label}')


def main():
    (root / 'work').mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='watch-qa-', dir=root / 'work') as temporary:
        observer = Hints()
        try:
            observer.configure({'one': [temporary]})
            wait_for(lambda: observer.snapshot('one')[2], 'native watcher registration')
            target = Path(temporary) / '生成照片.txt'
            target.write_text('generated fixture', encoding='utf-8')

            def find_hint():
                rows, overflow, healthy = observer.snapshot('one')
                return (rows, overflow) if healthy and any(key(row[0]) == key(target) for row in rows) else None

            rows, overflow = wait_for(find_hint, 'native file notification')
            assert observer.backend == 'ReadDirectoryChangesWatcher', observer.backend
            observer.ack('one', rows, overflow)
            print('PASS Windows ReadDirectoryChangesWatcher delivered a generated file hint')
        finally:
            observer.close()


if __name__ == '__main__':
    main()
