"""Export the native media format contract for the shared mobile API.

The native classifier is authoritative. Fail rather than silently introducing
a different enum or accepting formats which the desktop has disabled.
"""
from pathlib import Path
import hashlib
import json
import re

ROOT = Path(__file__).resolve().parent.parent


def generate():
    common = (ROOT / 'src-tauri/src/t_common.rs').read_bytes()
    text = re.sub(r'//[^\n]*', '', common.decode('utf-8'))
    classifier = (ROOT / 'src-tauri/src/t_utils.rs').read_text(encoding='utf-8')
    classifier = re.search(r'pub fn get_file_type\(.*?\n\}', classifier, re.S).group(0)
    mapping = {'image': (1, ('NORMAL_IMGS', 'FFMPEG_BACKED_IMGS')),
               'video': (2, ('VIDEOS',)), 'raw': (3, ('RAW_IMGS',))}
    extensions = {}
    for kind, (identifier, arrays) in mapping.items():
        if not re.search(re.escape('t_common::' + arrays[0]) + r'.*?return Some\(' + str(identifier) + r'\)', classifier, re.S):
            raise RuntimeError('Native media enum changed; review the API contract')
        extensions[kind] = sorted({extension for name in arrays for extension in re.findall(
            r'"([a-z0-9]+)"', re.search(r'pub const ' + name + r':.*?=\s*&\[(.*?)\];', text, re.S).group(1))})
    flat = [ext for values in extensions.values() for ext in values]
    if len(flat) != len(set(flat)):
        raise RuntimeError('Ambiguous native media extensions')
    return {'kindIds': {kind: value[0] for kind, value in mapping.items()},
            'source': 'src-tauri/src/t_common.rs + t_utils::get_file_type',
            'sourceSha256': hashlib.sha256(common).hexdigest(),
            'classifierSha256': hashlib.sha256(classifier.encode()).hexdigest(),
            'extensions': extensions}


def write_contract():
    target = ROOT / 'deployment/librephotos/fusion_media_types.json'
    data = (json.dumps(generate(), indent=2) + '\n').encode()
    if not target.is_file() or target.read_bytes() != data:
        target.write_bytes(data)
    return target


if __name__ == '__main__':
    print(write_contract())
