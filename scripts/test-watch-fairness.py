"""Isolated notification queue tests; no native watcher or real library."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'deployment/librephotos'))
from fusion_watch import Hints, key


class FairHints(unittest.TestCase):
    def setUp(self):
        self.hints = Hints()
        self.root = key(Path.cwd() / 'generated-fixture-root')
        self.hints.roots = {'one': (self.root,), 'two': (self.root,)}
        self.hints.watched = (self.root,)

    def path(self, number):
        return str(Path(self.root) / f'{number}.jpg')

    def test_unacknowledged_and_new_events_rotate_across_batches(self):
        self.hints.changed([(1, self.path(n)) for n in range(40)])
        seen = set()
        for batch in range(3):
            rows, _, _ = self.hints.snapshot('one', 16)
            seen.update(key(row[0]) for row in rows)
            self.hints.changed([(1, self.path(100 + batch))])
        self.assertTrue({key(self.path(n)) for n in range(40)} <= seen)
        self.assertEqual(len(self.hints.pending), 86)

    def test_old_ack_cannot_remove_newer_event_or_other_library(self):
        path = self.path(1)
        self.hints.changed([(1, path)])
        old, overflow, _ = self.hints.snapshot('one')
        self.hints.changed([(1, path)])
        self.hints.ack('one', old, overflow)
        self.assertIn(('one', key(path)), self.hints.pending)
        self.assertIn(('two', key(path)), self.hints.pending)
        latest, overflow, _ = self.hints.snapshot('one')
        self.hints.ack('one', latest, overflow)
        self.assertNotIn(('one', key(path)), self.hints.pending)
        self.assertIn(('two', key(path)), self.hints.pending)

    def test_overflow_and_concurrent_overflow_ack(self):
        self.hints.changed([(1, self.path(n)) for n in range(2050)])
        rows, overflow, _ = self.hints.snapshot('one')
        self.assertIsNotNone(overflow)
        self.hints.changed([(1, self.path(2051))])
        self.hints.ack('one', rows, overflow)
        self.assertNotEqual(self.hints.overflow.get('one'), overflow)
        self.assertLessEqual(len(self.hints.pending), 4096)


if __name__ == '__main__':
    unittest.main()
