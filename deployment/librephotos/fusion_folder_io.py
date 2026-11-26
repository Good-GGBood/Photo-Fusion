"""Checked directory IO over the existing file primitives, never rmtree.

Same-volume publication uses Windows' no-replace directory rename; copies use
the existing CopyFileEx/checksum/stream implementation. Entries are recorded
once, with copy ownership persisted separately by the shared task journal.
"""
import os
from pathlib import Path
import stat

import fusion_file_io as files


def _io_path(path):
    # A private staging basename can push a previously valid descendant over
    # MAX_PATH. Reuse the existing Win32 prefix for every directory IO boundary;
    # journal/native catalog paths keep their normal user-facing spelling.
    if os.name == 'nt':
        from fusion_windows_files import win_path
        return Path(win_path(path))
    return Path(path)


def lexists(path):
    """Include private long names and dangling links in ownership checks."""
    return os.path.lexists(_io_path(path))


def identity(path):
    value = files.stat_key(_io_path(path))
    return dict(device=value['device'], inode=value['inode'], identity='windows-file-id-v1')


def is_identity(path, expected):
    try:
        path = _io_path(path)
        value = path.lstat()
        return not getattr(value, 'st_file_attributes', 0) & 0x400 and not stat.S_ISLNK(value.st_mode) and files._identity_matches(identity(path), expected)
    except OSError:
        return False


def inventory(root, checksums=True):
    root = _io_path(root)
    directories, resources = {}, {}
    def visit(path):
        value = path.lstat()
        if stat.S_ISLNK(value.st_mode) or getattr(value, 'st_file_attributes', 0) & 0x400:
            raise files.FileChanged('目录包含链接、挂载点或占位资源，未跟随它执行文件操作')
        relative = path.relative_to(root).as_posix()
        if stat.S_ISDIR(value.st_mode):
            extra = {}
            if os.name == 'nt':
                from fusion_windows_files import streams, entries
                extra = streams(path) if checksums else entries(path)
            directories[relative] = dict(**identity(path), mtime_ns=value.st_mtime_ns,
                atime_ns=value.st_atime_ns, mode=stat.S_IMODE(value.st_mode),
                attributes=getattr(value, 'st_file_attributes', 0), streams=extra)
            for child in sorted(path.iterdir()):
                visit(child)
            if files.stat_key(path)['mtime_ns'] != value.st_mtime_ns:
                raise files.FileChanged('目录在读取期间发生变化，请刷新后重试')
        elif stat.S_ISREG(value.st_mode):
            resources[relative] = files.fingerprint(path) if checksums else files.stat_key(path)
        else:
            raise files.FileChanged('目录包含无法校验的特殊资源，未执行操作')
    visit(root)
    if '.' not in directories:
        raise files.FileChanged('请选择普通文件夹')
    return dict(directories=directories, files=resources)


def signature(tree):
    return dict(directories={p:{k:v for k,v in meta.items() if k not in ('atime_ns','streams')}
                             for p,meta in tree['directories'].items()},
                files={p:{k:meta[k] for k in ('device','inode','size','mtime_ns')}
                       for p,meta in tree['files'].items()})


def matches(root, expected, original_identity=True):
    try:
        actual = inventory(root)
        if actual['files'].keys() != expected['files'].keys() or actual['directories'].keys() != expected['directories'].keys():
            return False
        for rel, meta in expected['directories'].items():
            found = actual['directories'][rel]
            if original_identity and not files._identity_matches(found, meta):return False
            if found['mtime_ns'] != meta['mtime_ns'] or found['streams'] != meta['streams']:return False
        for rel, meta in expected['files'].items():
            found = actual['files'][rel]
            if original_identity and not files._identity_matches(found, meta):return False
            if any(found[key] != meta[key] for key in ('size','mtime_ns','sha256','streams')):return False
        return True
    except (OSError, files.FileChanged):
        return False


def rename(source, destination):
    source, destination = _io_path(source), _io_path(destination)
    if os.name == 'nt':
        files.rename_no_replace(source, destination)
    elif os.sys.platform.startswith('linux'):
        import ctypes
        api = ctypes.CDLL(None, use_errno=True)
        operation = api.renameat2
        operation.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        operation.restype = ctypes.c_int
        if operation(-100, os.fsencode(source), -100, os.fsencode(destination), 1):
            error = ctypes.get_errno()
            raise OSError(error, os.strerror(error), str(destination))
    else:
        raise OSError('当前平台未提供目录独占改名接口，原目录已保留')


def _directory_metadata(source, destination, meta, owner):
    if not is_identity(destination,owner):raise files.RecoveryRequired('复制目录身份已变化，未修改它的属性')
    if os.name == 'nt':
        from fusion_windows_files import win_path
        for name in meta['streams']:
            with open(win_path(source) + name, 'rb') as incoming, open(win_path(destination) + name, 'xb') as outgoing:
                while block := incoming.read(1024 * 1024):outgoing.write(block)
                outgoing.flush();os.fsync(outgoing.fileno())
        # Only the settable file attribute subset. ACLs inherit the new parent,
        # just as Windows' normal cross-volume moves do.
        import ctypes
        from ctypes import wintypes
        from fusion_windows_files import identity as handle_identity
        api=ctypes.WinDLL('kernel32',use_last_error=True)
        create=api.CreateFileW
        create.argtypes=[wintypes.LPCWSTR,wintypes.DWORD,wintypes.DWORD,wintypes.LPVOID,wintypes.DWORD,wintypes.DWORD,wintypes.HANDLE]
        create.restype=wintypes.HANDLE
        handle=create(win_path(destination),0x180,7,None,3,0x02000000|0x00200000,None)
        if handle==ctypes.c_void_p(-1).value:raise ctypes.WinError(ctypes.get_last_error())
        close=api.CloseHandle;close.argtypes=[wintypes.HANDLE];close.restype=wintypes.BOOL
        class Basic(ctypes.Structure):
            _fields_=[('created',ctypes.c_longlong),('accessed',ctypes.c_longlong),('written',ctypes.c_longlong),('changed',ctypes.c_longlong),('attributes',wintypes.DWORD)]
        try:
            if not files._identity_matches(handle_identity(native_handle=handle),owner):raise files.RecoveryRequired('目录在设置时间前变化，未采用旧路径')
            get=api.GetFileInformationByHandleEx;get.argtypes=[wintypes.HANDLE,ctypes.c_int,wintypes.LPVOID,wintypes.DWORD];get.restype=wintypes.BOOL
            put=api.SetFileInformationByHandle;put.argtypes=get.argtypes;put.restype=wintypes.BOOL
            value=Basic()
            if not get(handle,0,ctypes.byref(value),ctypes.sizeof(value)):raise ctypes.WinError(ctypes.get_last_error())
            mask=1|2|4|32|256|4096|8192
            value.created=0;value.changed=0;value.accessed=116444736000000000+meta['atime_ns']//100;value.written=116444736000000000+meta['mtime_ns']//100
            value.attributes=(value.attributes&~mask)|(meta['attributes']&mask)
            if not put(handle,0,ctypes.byref(value),ctypes.sizeof(value)):raise ctypes.WinError(ctypes.get_last_error())
        finally:close(handle)
    else:
        os.chmod(destination,meta['mode'],follow_symlinks=False)
        os.utime(destination,ns=(meta['atime_ns'],meta['mtime_ns']),follow_symlinks=False)


def copy(source, temporary, tree, save_owner, checkpoint, check_cancelled):
    source, temporary = _io_path(source),_io_path(temporary)
    directory_owners={}
    for index,(rel,meta) in enumerate(tree['directories'].items()):
        check_cancelled()
        target=temporary/rel
        target.mkdir()
        directory_owners[rel]=identity(target)
        save_owner(rel,directory_owners[rel],'directory')
        checkpoint('directory_created:'+str(index))
    for index,(rel,expected) in enumerate(tree['files'].items()):
        check_cancelled()
        def created(owner):
            save_owner(rel,owner,'file');checkpoint('copy_created:'+str(index))
        files.stage_copy(source/rel,temporary/rel,expected,on_created=created,check_cancelled=check_cancelled)
        checkpoint('copied:'+str(index))
    for rel,meta in reversed(list(tree['directories'].items())):
        _directory_metadata(source/rel,temporary/rel,meta,directory_owners[rel])
    if not matches(source,tree) or not matches(temporary,tree,False):
        raise files.FileChanged('目录复制结果、配套文件或附加信息不一致，原目录仍保留')


def restore(source, candidates, expected):
    source=_io_path(source)
    candidates=[_io_path(p) if p else p for p in candidates]
    found=next((files.actual_path(p) for p in candidates if p and is_identity(p,expected)),None)
    if found is None:raise files.RecoveryRequired('未找到任务原目录，已保留所有位置供检查')
    actual=files.actual_path(source)
    if actual and not is_identity(actual,expected):
        raise files.RecoveryRequired('原目录位置出现其他内容，未覆盖它')
    if found==source and found.name==source.name:return
    if actual:
        parking=next((Path(p) for p in candidates if p and Path(p)!=found and not os.path.lexists(p)),None)
        if parking is None:raise files.RecoveryRequired('目录大小写恢复位置被占用，已保留内容')
        rename(found,parking);rename(parking,source)
    else:rename(found,source)


def purge_copy(root, owners):
    """Rollback a private partial copy using O(1)-size persisted owner rows."""
    root=_io_path(root)
    if not os.path.lexists(root):return
    if '.' not in owners or not is_identity(root,owners['.']):
        raise files.RecoveryRequired('复制暂存目录的身份未确认，已保留内容')
    actual=inventory(root,False)
    for rel in list(actual['files'])+list(actual['directories']):
        if rel not in owners or not is_identity(root/rel,owners[rel]):
            raise files.RecoveryRequired('复制目录出现其他内容，未删除它')
    for rel in actual['files']:
        target=root/rel
        try:target.unlink()
        except PermissionError:
            if not is_identity(target,owners[rel]) or not getattr(target.lstat(),'st_file_attributes',0)&1:raise
            os.chmod(target,stat.S_IWRITE);target.unlink()
    for rel in reversed(list(actual['directories'])):
        target=root/rel
        try:target.rmdir()
        except PermissionError:
            if not is_identity(target,owners[rel]) or not getattr(target.lstat(),'st_file_attributes',0)&1:raise
            os.chmod(target,stat.S_IWRITE);target.rmdir()


def delete_remaining(root, tree, key, checkpoint):
    """Finish an accepted directory deletion, including a partially cleaned one.

    Every remaining leaf keeps its OS identity and content. Unknown entries,
    links or new content stop cleanup; no recursive unverified delete is used.
    """
    root=_io_path(root)
    if not os.path.lexists(root):return
    if not is_identity(root,tree['directories']['.']):raise files.RecoveryRequired('待清理目录已被替换，已保留内容')
    parked={str(Path(rel).parent/('.photofusion-'+key+'-'+str(i)+'.cleanup')).replace('\\','/'):expected
            for i,(rel,expected) in enumerate(tree['files'].items())}
    allowed={**tree['files'],**parked}
    actual=inventory(root,False)
    for rel in actual['directories']:
        if rel not in tree['directories'] or not is_identity(root/rel,tree['directories'][rel]):
            raise files.RecoveryRequired('待清理目录出现新的子目录，已保留内容')
        if os.name=='nt':
            from fusion_windows_files import streams
            if streams(root/rel)!=tree['directories'][rel]['streams']:
                raise files.RecoveryRequired('待清理目录的附加信息已变化，已保留内容')
    for rel in actual['files']:
        if rel not in allowed or not files.matches(root/rel,allowed[rel]):
            raise files.RecoveryRequired('待清理目录出现新文件或新内容，已保留内容')
    for index,(rel,expected) in enumerate(tree['files'].items()):
        source=root/rel;park=source.parent/('.photofusion-'+key+'-'+str(index)+'.cleanup')
        try:warning=files.remove_original(source,park,expected)
        except PermissionError:
            if not files.matches(park,expected) or not getattr(park.lstat(),'st_file_attributes',0)&1:raise
            os.chmod(park,stat.S_IWRITE)
            warning=files.remove_original(source,park,expected)
        if warning:raise files.RecoveryRequired(warning)
        checkpoint('file_cleaned:'+str(index))
    for index,rel in enumerate(reversed(list(tree['directories']))):
        target=root/rel
        if not os.path.lexists(target):continue
        if not is_identity(target,tree['directories'][rel]):raise files.RecoveryRequired('子目录身份已变化，已保留内容')
        try:target.rmdir()
        except PermissionError:
            if not is_identity(target,tree['directories'][rel]) or not getattr(target.lstat(),'st_file_attributes',0)&1:raise
            os.chmod(target,stat.S_IWRITE);target.rmdir()
        checkpoint('directory_cleaned:'+str(index))
