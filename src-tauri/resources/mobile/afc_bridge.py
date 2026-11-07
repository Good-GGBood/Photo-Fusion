"""Photo Fusion's read-only AFC adapter for pymobiledevice3 11.40.1.

No camera-roll delete/write API is exposed. The separate `pair` operation is
only invoked by an explicit Trust button. Import and automatic discovery never
initiate pairing. All media bytes are streamed without conversion.
"""
import asyncio
import json
import logging
import os
from pathlib import Path
import posixpath
import site
import sys

if hasattr(sys.stderr, 'reconfigure'):
    sys.stderr.reconfigure(encoding='utf-8', errors='backslashreplace')

runtime = Path(sys.executable).parent
packages = runtime / 'Lib/site-packages'
site.addsitedir(str(packages))
_dll_dirs = []
if os.name == 'nt':
    for folder in [packages/'pywin32_system32', packages/'win32', packages/'av.libs']:
        if folder.is_dir():
            _dll_dirs.append(os.add_dll_directory(str(folder)))
logging.basicConfig(level=logging.ERROR, stream=sys.stderr)


def remote(path):
    if not isinstance(path, str) or len(path) > 8192 or '\\' in path or '\0' in path or any(p in ('.', '..') for p in path.split('/')):
        raise ValueError('设备路径不合法')
    return '/' + path.strip('/')


def record(path, info):
    kind = info.get('st_ifmt')
    modified = info.get('st_mtime')
    try:
        modified = int(modified.timestamp()) if hasattr(modified, 'timestamp') else None
    except (OSError, OverflowError, ValueError):
        modified = None
    return {'id': path.strip('/'), 'path': path.strip('/'), 'name': posixpath.basename(path),
            'folder': kind == 'S_IFDIR', 'size': info.get('st_size'), 'modified': modified,
            'error': None if kind in ('S_IFDIR', 'S_IFREG') else f'不跟随设备链接或特殊资源：{kind}'}


async def run(request):
    from pymobiledevice3.usbmux import list_devices
    from pymobiledevice3.lockdown import create_using_usbmux
    from pymobiledevice3.services.afc import AfcService
    op = request.get('op')
    if op == 'devices':
        result = []
        for device in await list_devices():
            if not device.is_usb:
                continue
            result.append({'id': 'iphone:' + device.serial, 'name': 'iPhone / iPad · ' + device.serial[-8:],
                           'channel': 'iphone', 'transportId': str(device.devid)})
        return {'devices': result, 'issues': []}
    identity = request['device']['id']
    if not identity.startswith('iphone:'):
        raise ValueError('无效的 iPhone 标识')
    serial = identity[len('iphone:'):]
    # `autopair=False` avoids new host trust prompts during automatic imports.
    lockdown = await create_using_usbmux(serial=serial, connection_type='USB', autopair=op == 'pair', label='Photo Fusion USB Import')
    try:
        if op == 'pair':
            return {'paired': True, 'message': '已建立信任；可刷新设备后读取 DCIM。'}
        async with AfcService(lockdown) as afc:
            if op == 'session':
                return await session(afc)
            path = remote(request.get('path', ''))
            if op == 'stat':
                return {'entry': record(path, await afc.stat(path))}
            if op == 'list':
                entries = []
                for name in await afc.listdir(path):
                    if name in ('.', '..'):
                        continue
                    child = posixpath.join(path, name)
                    try:
                        entries.append(record(child, await afc.stat(child)))
                    except Exception as error:
                        entries.append({'id': child, 'path': child.strip('/'), 'name': name, 'folder': False,
                                        'size': None, 'modified': None, 'error': str(error)})
                return {'entries': entries}
            if op == 'read':
                handle = await afc.fopen(path, mode='r')
                try:
                    remaining = int((await afc.stat(path))['st_size'])
                    while remaining:
                        data = await afc.fread(handle, min(256 * 1024, remaining))
                        if not data:
                            raise IOError(f'源文件提前结束，仍缺少 {remaining} 字节')
                        sys.stdout.buffer.write(data)
                        sys.stdout.buffer.flush()
                        remaining -= len(data)
                finally:
                    await afc.fclose(handle)
                return None
            raise ValueError('不支持的 AFC 操作')
    finally:
        await lockdown.close()


def send(value):
    sys.stdout.buffer.write(json.dumps(value, ensure_ascii=True).encode('ascii') + b'\n')
    sys.stdout.buffer.flush()


async def session(afc):
    """One trusted AFC connection per job, with length-framed read-only streams."""
    send({'ready': True})
    while True:
        line = await asyncio.to_thread(sys.stdin.buffer.readline, 4 * 1024 * 1024)
        if not line:
            return
        request = json.loads(line)
        op = request.get('op')
        path = remote(request.get('path', ''))
        if op == 'read':
            # After the header, all bytes until length are media bytes. On an
            # error close the stream rather than inserting JSON into the file.
            handle = await afc.fopen(path, mode='r')
            try:
                length = int((await afc.stat(path))['st_size'])
                send({'length': length})
                remaining = length
                while remaining:
                    data = await afc.fread(handle, min(256 * 1024, remaining))
                    if not data:
                        raise IOError(f'源文件提前结束，仍缺少 {remaining} 字节')
                    sys.stdout.buffer.write(data)
                    sys.stdout.buffer.flush()
                    remaining -= len(data)
                send({'done': True, 'bytes': length})
            finally:
                await afc.fclose(handle)
            continue
        try:
            if op == 'stat':
                send({'entry': record(path, await afc.stat(path))})
            elif op == 'list':
                entries = []
                for name in await afc.listdir(path):
                    if name in ('.', '..'):
                        continue
                    child = posixpath.join(path, name)
                    try:
                        entries.append(record(child, await afc.stat(child)))
                    except Exception as error:
                        entries.append({'id': child, 'path': child.strip('/'), 'name': name, 'folder': False,
                                        'size': None, 'modified': None, 'error': str(error)})
                send({'entries': entries})
            else:
                send({'error': '不支持的只读 AFC 会话操作'})
        except Exception as error:
            send({'error': f'{type(error).__name__}: {error}'})


def main():
    request = json.loads(sys.stdin.buffer.readline(4 * 1024 * 1024))
    try:
        result = asyncio.run(run(request))
        if request.get('op') not in ('read', 'session'):
            print(json.dumps(result, ensure_ascii=True), flush=True)
    except Exception as error:
        message = f'{type(error).__name__}: {error}'
        if type(error).__name__ == 'ConnectionFailedToUsbmuxdError':
            message = '无法连接 Apple 设备服务；请安装并启动 Apple Devices（或 iTunes 的 Apple Mobile Device Service），解锁手机后通过 USB 重连。'
        elif type(error).__name__ in ('NotPairedError', 'InvalidHostIDError', 'UserDeniedPairingError', 'PasswordRequiredError'):
            message = '此电脑尚未获准读取设备；请解锁手机，点击“信任 / 配对这台 iPhone”，并在手机上确认信任。'
        if request.get('op') in ('read', 'session'):
            print(message, file=sys.stderr, flush=True)
        else:
            print(json.dumps({'error': message}, ensure_ascii=True), flush=True)
        return 2
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
