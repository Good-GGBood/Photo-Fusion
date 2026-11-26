"""File primitives for durable native-catalog operations.

Use Windows' non-replacing os.rename and exclusive tempfile creation. POSIX
regular-file rename uses link+unlink so a late target is never overwritten.
Plans and their recovery are owned by fusion_file_operations, not this module.
"""
import hashlib
import os
import re
from pathlib import Path
import shutil
import stat


def _native_path(path):
    """Return an OS path that can address extended-length Windows names."""
    value=os.fspath(path)
    if os.name=='nt':
        from fusion_windows_files import win_path
        return win_path(value)
    return value


def unlink(path):
    """Remove one file without falling back to the Win32 MAX_PATH spelling."""
    os.unlink(_native_path(path))


def _confirm_missing(path, error):
    """An unavailable share is not proof that an owned file disappeared."""
    if os.name != 'nt':
        return
    if getattr(error, 'winerror', None) not in (None, 2, 3):
        raise error
    anchor = Path(path).anchor
    if (anchor.startswith('\\\\') and not anchor.startswith('\\\\?\\')
            or anchor.lower().startswith('\\\\?\\unc\\')):
        os.stat(_native_path(anchor))


def lexists(path):
    """Keep long names/dangling links visible and propagate unavailable IO."""
    try:
        os.lstat(_native_path(path))
    except FileNotFoundError as error:
        _confirm_missing(path, error)
        return False
    return True


class FileChanged(Exception):
    pass


class RecoveryRequired(Exception):
    pass


def _stat_key(value, path=None, fd=None):
    result=dict(device=value.st_dev,inode=value.st_ino,size=value.st_size,mtime_ns=value.st_mtime_ns)
    if os.name=='nt':
        from fusion_windows_files import identity
        result.update(identity(path=path,descriptor=fd))
    return result


def stat_key(path):
    path=Path(path)
    return _stat_key(os.stat(_native_path(path),follow_symlinks=False),path=path)


def _identity_matches(found, expected, legacy=False):
    device,inode=int(expected['device']),int(expected['inode'])
    actual_device,actual_inode=int(found['device']),int(found['inode'])
    if os.name=='nt' and legacy:
        # Earlier Windows Python exposed truncated serial/file IDs. Accept
        # that old representation only; new fingerprints carry an OS-ID epoch.
        device_ok=device==actual_device or 0<=device<=0xffffffff and device==(actual_device&0xffffffff)
        inode_ok=inode==actual_inode or 0<=inode<=0xffffffffffffffff and inode==(actual_inode&0xffffffffffffffff)
        return device_ok and inode_ok
    return device==actual_device and inode==actual_inode


def stat_signature_matches(found, expected):
    fields=('device','inode','size','mtime_ns')
    if not isinstance(expected,dict) or any(not isinstance(expected.get(k),str) or not re.fullmatch(r'-?[0-9]{1,64}',expected[k]) for k in fields):return False
    try:
        return _identity_matches(found,expected,legacy=True) and all(int(found[k])==int(expected[k]) for k in ('size','mtime_ns'))
    except (ValueError,TypeError,KeyError):return False


def _regular(value):
    return (stat.S_ISREG(value.st_mode)
            and not getattr(value, 'st_file_attributes', 0) & 0x400)


def fingerprint(path):
    """Checksum one unchanged regular file; never follow a file symlink."""
    path = Path(path)
    before = os.stat(_native_path(path),follow_symlinks=False)
    if not _regular(before):
        raise FileChanged('资源不是普通本地文件，未执行操作')
    with open(_native_path(path),'rb') as stream:
        opened = os.fstat(stream.fileno())
        before_key=_stat_key(before,path=path)
        if _stat_key(opened,fd=stream.fileno()) != before_key:
            raise FileChanged('原片在读取前已变化')
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
        after_key = _stat_key(os.fstat(stream.fileno()),fd=stream.fileno())
    if after_key != before_key or stat_key(path) != before_key:
        raise FileChanged('原片在读取期间已变化')
    extra={}
    if os.name=='nt':
        from fusion_windows_files import streams
        extra=streams(path)
        if stat_key(path) != before_key:
            raise FileChanged('原片附加信息在读取期间已变化')
    result=dict(**before_key,sha256=digest,streams=extra)
    if os.name=='nt':result['identity']='windows-file-id-v1'
    return result


def matches(path, expected, original_identity=True):
    try:
        found = fingerprint(path)
    except (OSError, FileChanged):
        return False
    fields = ('size','mtime_ns','sha256') if original_identity else ('size','sha256')
    identity_ok=not original_identity or _identity_matches(found,expected,legacy=expected.get('identity')!='windows-file-id-v1')
    return identity_ok and all(found[key] == expected[key] for key in fields) and found['streams']==expected.get('streams',{})


def owner_matches(path, expected):
    """Whether an operation-owned temporary is still that same regular file."""
    try:
        found=os.stat(_native_path(path),follow_symlinks=False)
        return _regular(found) and _identity_matches(_stat_key(found,path=path),expected,legacy=expected.get('identity')!='windows-file-id-v1')
    except OSError:
        return False


def actual_path(path):
    """Resolve the actual basename case when Windows aliases an old spelling."""
    path=Path(path)
    if not lexists(path):return None
    if os.name!='nt':return path
    try:
        names=[path.parent/p.name for p in Path(_native_path(path.parent)).iterdir()
               if os.path.normcase(p.name)==os.path.normcase(path.name)]
    except FileNotFoundError as error:
        _confirm_missing(path, error)
        return None
    return next((p for p in names if p.name==path.name),names[0] if len(names)==1 else None)


def rename_no_replace(source, destination):
    """A competing destination always survives, even after an earlier preview."""
    source, destination = Path(source), Path(destination)
    if os.name == 'nt':
        # On Windows os.rename fails if the destination exists. os.replace and
        # shutil.move do not provide the required no-replace contract.
        os.rename(_native_path(source), _native_path(destination))
    else:
        os.link(source, destination, follow_symlinks=False)
        try:
            source.unlink()
        except OSError:
            if os.path.samefile(source, destination):
                destination.unlink()
            raise


def stage_copy(source, temporary, expected, on_created=None, check_cancelled=None):
    """Make a durable copy in the destination volume while retaining its source.

    The exclusive, operation-owned temporary path must be in the persisted
    plan before this is called. It remains available for recovery on failure.
    """
    source, temporary = Path(source), Path(temporary)
    before = os.stat(_native_path(source),follow_symlinks=False)
    before_key=_stat_key(before,path=source)
    if not _regular(before) or not _identity_matches(before_key,expected,legacy=expected.get('identity')!='windows-file-id-v1') or any(before_key[k]!=expected[k] for k in ('size','mtime_ns')):
        raise FileChanged('原片已变化，未复制旧版本')
    if os.name=='nt':
        from fusion_windows_files import copy,streams
        if streams(source)!=expected.get('streams',{}):
            raise FileChanged('原片附加信息已变化，未复制旧版本')
        copy(source,temporary,on_created,check_cancelled)
        if stat_key(source)!=before_key or not matches(source,expected):
            raise FileChanged('原片在复制期间已变化')
        if not matches(temporary,expected,original_identity=False):
            raise FileChanged('复制结果或附加信息校验失败，原片仍保留')
        return
    digest = hashlib.sha256()
    with source.open('rb') as incoming, temporary.open('xb') as outgoing:
        if on_created:on_created(_stat_key(os.fstat(outgoing.fileno())))
        if _stat_key(os.fstat(incoming.fileno())) != _stat_key(before):
            raise FileChanged('原片在复制前已变化')
        while chunk := incoming.read(1024 * 1024):
            if check_cancelled:check_cancelled()
            outgoing.write(chunk)
            digest.update(chunk)
        outgoing.flush()
        os.fsync(outgoing.fileno())
        if _stat_key(os.fstat(incoming.fileno())) != _stat_key(before):
            raise FileChanged('原片在复制期间已变化')
    if digest.hexdigest() != expected['sha256']:
        raise FileChanged('原片校验已变化，未采用复制结果')
    if _stat_key(os.stat(_native_path(source),follow_symlinks=False)) != _stat_key(before):
        raise FileChanged('原位置在复制期间变化，未采用旧路径信息')
    shutil.copystat(source, temporary, follow_symlinks=False)
    if _stat_key(os.stat(_native_path(source),follow_symlinks=False)) != _stat_key(before):
        raise FileChanged('原片在保留时间信息时变化')
    if not matches(temporary, expected, original_identity=False):
        raise FileChanged('复制结果校验失败，原片仍保留')


def remove_original(source, parked, expected):
    """Clean a committed cross-volume source, preserving any new replacement.

    First park it at the plan's private sibling name and verify it again. A
    changed file is restored if possible, otherwise retained for human review.
    No file at the public old name is unlinked after a separate path check.
    """
    source, parked = Path(source), Path(parked)
    if source.parent != parked.parent or not parked.name.startswith('.photofusion-'):
        raise ValueError('无效的文件恢复位置')
    if lexists(parked):
        if not matches(parked, expected):
            raise RecoveryRequired('恢复位置的文件已变化，已保留全部内容')
    elif not lexists(source):
        return None
    elif not matches(source, expected):
        return '原位置出现新的文件内容，已保留；移动的原片仍在目标文件夹'
    else:
        rename_no_replace(source, parked)
        if not matches(parked, expected):
            if not lexists(source):
                rename_no_replace(parked, source)
            raise RecoveryRequired('原片在清理期间变化，已保留全部内容')
    unlink(parked)
    return '原位置出现新文件，已保留' if lexists(source) else None
