"""Explicit roots for generated integration fixtures; no implicit external disk."""
from pathlib import Path
import os
import re


def test_phase_root(project, default):
    """Keep an explicitly selected test run separate from older evidence."""
    phase = os.environ.get('FUSION_TEST_PHASE', default)
    if re.fullmatch(r'integration-phase[0-9]+', phase) is None:
        raise ValueError('FUSION_TEST_PHASE must name an integration-phase number')
    return Path(project) / 'work' / phase


def distinct_volume_root(value, source):
    if value is None:
        raise ValueError('Real cross-volume checks require --cross-volume-work')
    root = Path(value)
    if not root.is_absolute():
        raise ValueError('Use an absolute, explicitly provisioned cross-volume test root')
    if not root.is_dir() or root.is_symlink() or root.is_junction():
        raise ValueError('Cross-volume test root must be an existing ordinary directory')
    if root.stat().st_dev == Path(source).stat().st_dev:
        raise ValueError('Cross-volume test root is on the source volume; no cross-volume evidence')
    return root.resolve(strict=True)


def legacy_runtime_root(project, value):
    work = Path(project).resolve() / 'work'
    root = Path(os.path.abspath(value))
    if not root.is_relative_to(work) or root == work:
        raise ValueError('Legacy runtime fixture must be explicitly staged beneath this project work/')
    for path in (root, *root.parents):
        if path == work:
            break
        if path.exists() and (path.is_symlink() or path.is_junction()):
            raise ValueError('Legacy runtime fixture must not traverse a link or junction')
    root = root.resolve(strict=True)
    if not root.is_relative_to(work) or not root.is_dir():
        raise ValueError('Legacy runtime fixture is outside the isolated work directory')
    required = ('fusion_catalog.py', 'fusion_local_files.py', 'fusion_local_folders.py', 'fusion_directory_copy.py')
    if not all((root / name).is_file() and not (root / name).is_symlink() for name in required):
        raise ValueError('Legacy runtime fixture lacks required plain adapters')
    return root
