"""Security regression tests for reading Git metadata inside an isolated workspace."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT / 'work/phase7/git-metadata-safety'
WORK.mkdir(parents=True, exist_ok=True)
SPEC = spec_from_file_location('watcher_outage', ROOT / 'scripts/test-watcher-outage-e2e.py')
MODULE = module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)
repository_head = MODULE.repository_head


class RepositoryHeadSafety(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='git-head-', dir=WORK)
        self.root = Path(self.temp.name)
        self.git = self.root / '.git'
        self.git.mkdir()

    def tearDown(self):
        self.temp.cleanup()

    def test_detached_hash(self):
        value = 'a' * 40
        (self.git / 'HEAD').write_text(value, encoding='ascii')
        self.assertEqual(repository_head(self.root), value)

    def test_symbolic_ref(self):
        value = 'b' * 40
        ref = self.git / 'refs/heads/qa'
        ref.parent.mkdir(parents=True)
        ref.write_text(value, encoding='ascii')
        (self.git / 'HEAD').write_text('ref: refs/heads/qa\n', encoding='ascii')
        self.assertEqual(repository_head(self.root), value)

    def test_packed_ref(self):
        value = 'c' * 40
        (self.git / 'HEAD').write_text('ref: refs/heads/qa\n', encoding='ascii')
        (self.git / 'packed-refs').write_text('# pack-refs\n' + value + ' refs/heads/qa\n', encoding='ascii')
        self.assertEqual(repository_head(self.root), value)

    def test_traversal_ref_is_not_read(self):
        (self.root / 'outside-ref').write_text('d' * 40, encoding='ascii')
        (self.git / 'HEAD').write_text('ref: ../outside-ref\n', encoding='ascii')
        self.assertEqual(repository_head(self.root), 'unresolved-in-isolated-source-runner')

    def test_missing_git_metadata_is_explicit(self):
        self.assertEqual(repository_head(self.root / 'missing'), 'unresolved-in-isolated-source-runner')

    def test_git_directory_symlink_is_not_followed(self):
        moved = self.root / 'real-git'
        moved.mkdir()
        (moved / 'HEAD').write_text('f' * 40, encoding='ascii')
        try:
            self.git.rmdir()
            self.git.symlink_to(moved, target_is_directory=True)
        except OSError as error:
            self.skipTest(f'Windows symlink privilege unavailable: {error}')
        self.assertEqual(repository_head(self.root), 'unresolved-in-isolated-source-runner')

    def test_ref_symlink_outside_git_directory_is_not_followed(self):
        external = self.root / 'outside-ref'
        external.write_text('e' * 40, encoding='ascii')
        ref = self.git / 'refs/heads/qa'
        ref.parent.mkdir(parents=True)
        (self.git / 'HEAD').write_text('ref: refs/heads/qa\n', encoding='ascii')
        try:
            ref.symlink_to(external)
        except OSError as error:
            self.skipTest(f'Windows symlink privilege unavailable: {error}')
        self.assertEqual(repository_head(self.root), 'unresolved-in-isolated-source-runner')


if __name__ == '__main__':
    unittest.main(verbosity=2)