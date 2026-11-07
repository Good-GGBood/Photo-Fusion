"""Protocol adapter checks with fake AFC transport; not a physical iPhone test."""
import asyncio
import contextlib
from datetime import datetime
import importlib.util
import io
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import patch

project = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('fusion_afc_bridge', project/'src-tauri/resources/mobile/afc_bridge.py')
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


class BridgeTests(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.data = bytes(range(256)) * 4096 + b'embedded-MP4-and-vendor-metadata'
        owner = self

        class AFC:
            def __init__(self, lockdown):
                self.cursor = 0
            async def __aenter__(self): return self
            async def __aexit__(self, *args): pass
            async def stat(self, path):
                if path.endswith('unavailable.JPG'): raise PermissionError('cloud or locked resource')
                return {'st_ifmt': 'S_IFREG', 'st_size': len(owner.data), 'st_mtime': datetime.fromtimestamp(100)}
            async def listdir(self, path): return ['.', '..', 'IMG_0001.JPG', 'IMG_0001.MOV', 'IMG_0001.AAE', 'unavailable.JPG']
            async def fopen(self, path, mode):
                self.cursor = 0
                owner.calls.append(('fopen', path, mode)); return 1
            async def fread(self, handle, size):
                result = owner.data[self.cursor:self.cursor+size]; self.cursor += len(result); return result
            async def fclose(self, handle): owner.calls.append(('fclose', handle))
            def fwrite(self, *args): raise AssertionError('Must never write to phone')
            def remove(self, *args): raise AssertionError('Must never delete from phone')

        async def close(): self.calls.append(('close',))
        async def lockdown(**kwargs):
            self.calls.append(('connect', kwargs)); return types.SimpleNamespace(close=close)
        async def devices(): return [types.SimpleNamespace(is_usb=True, serial='USB-PHONE', devid=3), types.SimpleNamespace(is_usb=False, serial='WIFI-PHONE', devid=4)]
        self.patch = patch.dict(sys.modules, {
            'pymobiledevice3.usbmux': types.SimpleNamespace(list_devices=devices),
            'pymobiledevice3.lockdown': types.SimpleNamespace(create_using_usbmux=lockdown),
            'pymobiledevice3.services.afc': types.SimpleNamespace(AfcService=AFC),
        })
        self.patch.start()
    def tearDown(self): self.patch.stop()
    def request(self, op, **extra): return {'op':op,'device':{'id':'iphone:USB-PHONE'},'path':'DCIM/IMG_0001.JPG',**extra}
    def test_only_usb_devices_are_listed(self):
        result = asyncio.run(bridge.run({'op':'devices'})); self.assertEqual([d['id'] for d in result['devices']], ['iphone:USB-PHONE'])
    def test_stat_errors_are_listed_and_components_are_preserved(self):
        result = asyncio.run(bridge.run(self.request('list',path='DCIM')))
        self.assertEqual(len(result['entries']),4)
        self.assertTrue(result['entries'][-1]['error'])
        self.assertTrue(all(entry['error'] is None for entry in result['entries'][:3]))
        self.assertEqual({r['name'] for r in result['entries'][:3]}, {'IMG_0001.JPG','IMG_0001.MOV','IMG_0001.AAE'})
        self.assertFalse(self.calls[0][1]['autopair'])
    def test_read_stream_is_byte_exact_and_read_only(self):
        output = types.SimpleNamespace(buffer=io.BytesIO())
        with patch.object(bridge.sys,'stdout',output): asyncio.run(bridge.run(self.request('read')))
        self.assertEqual(output.buffer.getvalue(),self.data)
        self.assertIn(('fopen','/DCIM/IMG_0001.JPG','r'),self.calls)
        self.assertIn(('fclose',1),self.calls)
        self.assertFalse(self.calls[0][1]['autopair'])
    def test_pairing_is_explicit_and_usb_scoped(self):
        asyncio.run(bridge.run(self.request('pair')))
        self.assertTrue(self.calls[0][1]['autopair'])
        self.assertEqual(self.calls[0][1]['connection_type'],'USB')
    def test_persistent_session_frames_multiple_files_and_metadata(self):
        commands = [{'op':'read','path':'DCIM/IMG_0001.JPG'}, {'op':'stat','path':'DCIM/IMG_0001.MOV'}, {'op':'read','path':'DCIM/IMG_0001.MOV'}]
        import json
        input_data = b''.join(json.dumps(command).encode() + b'\n' for command in commands)
        output = types.SimpleNamespace(buffer=io.BytesIO())
        with patch.object(bridge.sys,'stdout',output), patch.object(bridge.sys,'stdin',types.SimpleNamespace(buffer=io.BytesIO(input_data))):
            asyncio.run(bridge.run(self.request('session')))
        stream = io.BytesIO(output.buffer.getvalue())
        self.assertTrue(json.loads(stream.readline())['ready'])
        self.assertEqual(json.loads(stream.readline())['length'],len(self.data))
        self.assertEqual(stream.read(len(self.data)),self.data)
        self.assertTrue(json.loads(stream.readline())['done'])
        metadata = json.loads(stream.readline())
        self.assertIn('entry', metadata, metadata)
        self.assertEqual(metadata['entry']['name'],'IMG_0001.MOV')
        self.assertEqual(json.loads(stream.readline())['length'],len(self.data))
        self.assertEqual(stream.read(len(self.data)),self.data)
        self.assertTrue(json.loads(stream.readline())['done'])
        self.assertEqual(stream.read(),b'')
        self.assertEqual(len([call for call in self.calls if call[0]=='connect']),1)
    def test_path_traversal_is_rejected(self):
        for path in ['DCIM/../private','DCIM\\private','DCIM/./photo']:
            with self.assertRaises(ValueError): bridge.remote(path)

if __name__ == '__main__': unittest.main()
