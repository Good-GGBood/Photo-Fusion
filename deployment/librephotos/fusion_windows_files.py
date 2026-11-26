"""Windows' existing stream-preserving copy, with exclusive publication.

Uses documented Kernel32 CopyFileExW/FindFirstStreamW APIs, no new runtime.
https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-copyfileexw
"""
import ctypes
from ctypes import wintypes
import hashlib
import os
from pathlib import Path


def win_path(path):
    value = os.path.abspath(path)
    if value.startswith('\\\\?\\'):
        return value
    return '\\\\?\\UNC\\' + value[2:] if value.startswith('\\\\') else '\\\\?\\' + value


class StreamData(ctypes.Structure):
    _fields_ = [('size', ctypes.c_longlong), ('name', wintypes.WCHAR * (260 + 36))]


class FileId(ctypes.Structure):
    _fields_ = [('volume', ctypes.c_ulonglong), ('identifier', ctypes.c_ubyte * 16)]


def change_time(path):
    """NTFS change time catches in-place writes with restored last-write time.

    https://learn.microsoft.com/windows/win32/api/winbase/ns-winbase-file_basic_info
    This is separate from existing IO identities to retain journal compatibility.
    """
    class BasicInfo(ctypes.Structure):
        _fields_ = [('created', ctypes.c_longlong), ('accessed', ctypes.c_longlong),
                    ('written', ctypes.c_longlong), ('changed', ctypes.c_longlong),
                    ('attributes', wintypes.DWORD)]
    api=ctypes.WinDLL('kernel32',use_last_error=True)
    create=api.CreateFileW
    create.argtypes=[wintypes.LPCWSTR,wintypes.DWORD,wintypes.DWORD,wintypes.LPVOID,wintypes.DWORD,wintypes.DWORD,wintypes.HANDLE]
    create.restype=wintypes.HANDLE
    handle=create(win_path(path),0x80,7,None,3,0x00200000,None)
    if handle==ctypes.c_void_p(-1).value:raise ctypes.WinError(ctypes.get_last_error())
    try:
        query=api.GetFileInformationByHandleEx
        query.argtypes=[wintypes.HANDLE,ctypes.c_int,wintypes.LPVOID,wintypes.DWORD];query.restype=wintypes.BOOL
        value=BasicInfo()
        if not query(handle,0,ctypes.byref(value),ctypes.sizeof(value)):raise ctypes.WinError(ctypes.get_last_error())
        return int(value.changed)
    finally:
        close=api.CloseHandle;close.argtypes=[wintypes.HANDLE];close.restype=wintypes.BOOL;close(handle)


class LegacyFileInfo(ctypes.Structure):
    _fields_ = [('attributes', wintypes.DWORD), ('created', wintypes.FILETIME),
                ('accessed', wintypes.FILETIME), ('written', wintypes.FILETIME),
                ('volume', wintypes.DWORD), ('size_high', wintypes.DWORD),
                ('size_low', wintypes.DWORD), ('links', wintypes.DWORD),
                ('index_high', wintypes.DWORD), ('index_low', wintypes.DWORD)]


def identity(path=None, descriptor=None, native_handle=None):
    """Stable OS volume/file IDs across the existing 3.11/3.13 runtimes."""
    api = ctypes.WinDLL('kernel32', use_last_error=True)
    opened = False
    if descriptor is not None:
        import msvcrt
        handle = msvcrt.get_osfhandle(descriptor)
    elif native_handle is not None:
        handle = native_handle
    else:
        create = api.CreateFileW
        create.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                           wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
        create.restype = wintypes.HANDLE
        handle = create(win_path(path), 0x80, 7, None, 3, 0x02000000 | 0x00200000, None)
        if handle == ctypes.c_void_p(-1).value:
            raise ctypes.WinError(ctypes.get_last_error())
        opened = True
    try:
        info = FileId()
        query = api.GetFileInformationByHandleEx
        query.argtypes = [wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD]
        query.restype = wintypes.BOOL
        if query(handle, 18, ctypes.byref(info), ctypes.sizeof(info)):
            return dict(device=int(info.volume), inode=int.from_bytes(bytes(info.identifier), 'little'))
        error = ctypes.get_last_error()
        if error not in (1, 50, 87):
            raise ctypes.WinError(error)
        # Some removable/network filesystems provide the legacy OS identifier.
        # Both runtimes use this same API fallback rather than Python st_dev.
        older = LegacyFileInfo()
        query_old = api.GetFileInformationByHandle
        query_old.argtypes = [wintypes.HANDLE, ctypes.POINTER(LegacyFileInfo)]
        query_old.restype = wintypes.BOOL
        if not query_old(handle, ctypes.byref(older)):
            raise ctypes.WinError(ctypes.get_last_error())
        return dict(device=int(older.volume), inode=(int(older.index_high) << 32) | int(older.index_low))
    finally:
        if opened:
            close = api.CloseHandle
            close.argtypes = [wintypes.HANDLE]
            close.restype = wintypes.BOOL
            close(handle)


def entries(path):
    api = ctypes.WinDLL('kernel32', use_last_error=True)
    first = api.FindFirstStreamW
    first.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, ctypes.POINTER(StreamData), wintypes.DWORD]
    first.restype = wintypes.HANDLE
    next_stream = api.FindNextStreamW
    next_stream.argtypes = [wintypes.HANDLE, ctypes.POINTER(StreamData)]
    next_stream.restype = wintypes.BOOL
    close = api.FindClose
    close.argtypes = [wintypes.HANDLE]
    close.restype = wintypes.BOOL
    data = StreamData()
    handle = first(win_path(path), 0, ctypes.byref(data), 0)
    if handle == ctypes.c_void_p(-1).value:
        error = ctypes.get_last_error()
        if error in (38, 87):
            return {}
        raise ctypes.WinError(error)
    result = {}
    try:
        while True:
            name = data.name
            if name != '::$DATA':
                if not name.startswith(':') or not name.endswith(':$DATA') or '\\' in name or '/' in name:
                    raise OSError('Invalid file stream name')
                result[name] = int(data.size)
            if not next_stream(handle, ctypes.byref(data)):
                error = ctypes.get_last_error()
                if error != 38:
                    raise ctypes.WinError(error)
                break
    finally:
        close(handle)
    return result


def streams(path):
    before = entries(path)
    result = {}
    for name, size in before.items():
        digest, length = hashlib.sha256(), 0
        with open(win_path(path) + name, 'rb') as stream:
            while block := stream.read(1024 * 1024):
                length += len(block)
                digest.update(block)
        if length != size:
            raise OSError('File stream changed while reading')
        result[name] = dict(size=size, sha256=digest.hexdigest())
    if entries(path) != before:
        raise OSError('File streams changed while reading')
    return result


def copy(source, destination, on_created=None, check_cancelled=None):
    """CopyFileEx refuses an existing destination and retains partials on stop."""
    api = ctypes.WinDLL('kernel32', use_last_error=True)
    progress_type = ctypes.WINFUNCTYPE(wintypes.DWORD, *([ctypes.c_longlong] * 4),
                                      wintypes.DWORD, wintypes.DWORD,
                                      wintypes.HANDLE, wintypes.HANDLE, wintypes.LPVOID)
    flush = api.FlushFileBuffers
    flush.argtypes = [wintypes.HANDLE]
    flush.restype = wintypes.BOOL
    errors, created = [], [False]

    def progress(total, transferred, stream_size, stream_transferred, number, reason, source_handle, target_handle, context):
        try:
            if not created[0]:
                created[0] = True
                if on_created:
                    value = Path(win_path(destination)).stat(follow_symlinks=False)
                    on_created(dict(**identity(native_handle=target_handle), size=value.st_size,
                                    mtime_ns=value.st_mtime_ns, identity='windows-file-id-v1'))
            if check_cancelled:
                check_cancelled()
            if stream_transferred == stream_size and not flush(target_handle):
                raise ctypes.WinError(ctypes.get_last_error())
            return 0  # PROGRESS_CONTINUE
        except BaseException as error:
            errors.append(error)
            return 2  # PROGRESS_STOP: leave the owned partial for journal recovery.

    callback = progress_type(progress)
    function = api.CopyFileExW
    function.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR, progress_type, wintypes.LPVOID,
                         ctypes.POINTER(wintypes.BOOL), wintypes.DWORD]
    function.restype = wintypes.BOOL
    cancelled = wintypes.BOOL(False)
    success = function(win_path(source), win_path(destination), callback, None, ctypes.byref(cancelled), 1 | 2)
    if errors:
        raise errors[0]
    if not success:
        raise ctypes.WinError(ctypes.get_last_error())
    if not created[0]:
        raise OSError('Native copy did not confirm ownership of its temporary')
