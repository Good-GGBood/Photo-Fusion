"""Check real non-replacing moves/copies and recovery-safe source cleanup.

Only generated files in the supplied work directories are touched. Controlled
race injections below are recorded separately from the actual OS operations.
"""
from pathlib import Path
import argparse
import json
import os
import sys
import uuid
from unittest.mock import patch
from fusion_test_paths import distinct_volume_root, test_phase_root

ROOT=Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser()
parser.add_argument('--cross-volume-work',type=Path)
args=parser.parse_args()
work=test_phase_root(ROOT, 'integration-phase9')/'io'
work.mkdir(parents=True,exist_ok=True)
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
import fusion_file_io as io
checks=[]


def fixture():
    directory=work/str(uuid.uuid4());directory.mkdir()
    source=directory/'source.jpg';source.write_bytes(b'generated original bytes'*8192)
    return directory,source,io.fingerprint(source)


def check(name,action):
    action();checks.append(name);print('PASS '+name,flush=True)


def no_replace():
    d,s,before=fixture();target=d/'existing.jpg';target.write_bytes(b'an unrelated destination')
    try:io.rename_no_replace(s,target)
    except FileExistsError:pass
    else:raise AssertionError('An existing destination was replaced')
    assert io.matches(s,before) and target.read_bytes()==b'an unrelated destination'


def real_move():
    d,s,before=fixture();target=d/'renamed.jpg'
    io.rename_no_replace(s,target)
    assert not s.exists() and io.matches(target,before)


def copy_and_cleanup():
    d,s,before=fixture();temp=d/'.photofusion-test.part';target=d/'committed.jpg'
    io.stage_copy(s,temp,before);assert io.matches(s,before)
    io.rename_no_replace(temp,target);assert io.matches(target,before,False)
    assert io.remove_original(s,d/'.photofusion-cleanup',before) is None
    assert not s.exists() and not (d/'.photofusion-cleanup').exists()
    assert io.matches(target,before,False)


def long_cleanup_path():
    if os.name!='nt':
        return
    root=work/('long-'+uuid.uuid4().hex);root.mkdir()
    filler='x'*max(1,220-len(str(root)));d=root/filler;d.mkdir()
    source=d/'source.jpg';source.write_bytes(b'generated long-path source')
    before=io.fingerprint(source);temporary=d/'.photofusion-test.part';target=d/'committed.jpg'
    parked=d/('.photofusion-'+uuid.uuid4().hex+'.cleanup')
    assert len(str(source))<260<len(str(parked)),(len(str(source)),len(str(parked)))
    io.stage_copy(source,temporary,before);io.rename_no_replace(temporary,target)
    assert io.remove_original(source,parked,before) is None
    assert not source.exists() and io.matches(target,before,False)
    assert not os.path.lexists(io._native_path(parked))


def long_copy_ownership():
    if os.name!='nt':return
    base=work/('lc-'+uuid.uuid4().hex[:8]);base.mkdir()
    padding=232-len(str(base))-1
    assert padding>0,'Fixture checkout is too deep for a short source name'
    directory=base/('p'*padding);directory.mkdir()
    source=directory/'source.jpg';source.write_bytes(b'generated CopyFileEx ownership bytes'*4096)
    temporary=directory/('.photofusion-'+uuid.uuid4().hex+'.part')
    assert len(str(source))<260<len(str(temporary))
    expected=io.fingerprint(source);owners=[]
    io.stage_copy(source,temporary,expected,on_created=owners.append)
    assert len(owners)==1 and io.owner_matches(temporary,owners[0])
    assert io.matches(temporary,expected,False) and io.matches(source,expected)
    actual=io.actual_path(temporary)
    assert actual is not None and actual.name==temporary.name and actual.parent==temporary.parent
    assert io.lexists(temporary)
    io.unlink(actual)
    assert not io.lexists(temporary) and io.matches(source,expected)


def source_replaced():
    d,s,before=fixture();temp=d/'.photofusion-test.part';target=d/'committed.jpg'
    io.stage_copy(s,temp,before);io.rename_no_replace(temp,target)
    s.unlink();s.write_bytes(b'a new file at the old name')
    assert io.remove_original(s,d/'.photofusion-cleanup',before)
    assert s.read_bytes()==b'a new file at the old name' and io.matches(target,before,False)


def foreign_recovery_file():
    d,s,before=fixture();parked=d/'.photofusion-cleanup';parked.write_bytes(b'foreign recovery content')
    try:io.remove_original(s,parked,before)
    except io.RecoveryRequired:pass
    else:raise AssertionError('Unrecognized recovery data was removed')
    assert parked.read_bytes()==b'foreign recovery content' and io.matches(s,before)


def new_source_after_park():
    d,s,before=fixture();temp=d/'.photofusion-test.part';target=d/'committed.jpg'
    io.stage_copy(s,temp,before);io.rename_no_replace(temp,target)
    rename=io.rename_no_replace
    def racing_rename(source,dest):
        rename(source,dest);s.write_bytes(b'new content after original was parked')
    with patch.object(io,'rename_no_replace',racing_rename):
        warning=io.remove_original(s,d/'.photofusion-cleanup',before)
    assert warning and s.read_bytes()==b'new content after original was parked'
    assert io.matches(target,before,False)


def changed_during_park():
    d,s,before=fixture();temp=d/'.photofusion-test.part';target=d/'committed.jpg'
    io.stage_copy(s,temp,before);io.rename_no_replace(temp,target)
    rename=io.rename_no_replace
    def racing_rename(source,dest):
        if Path(source)==s:s.write_bytes(b'changed before the final park')
        rename(source,dest)
    with patch.object(io,'rename_no_replace',racing_rename):
        try:io.remove_original(s,d/'.photofusion-cleanup',before)
        except io.RecoveryRequired:pass
        else:raise AssertionError('A changed parked source was removed')
    assert s.read_bytes()==b'changed before the final park'
    assert io.matches(target,before,False)


def content_changed_with_restored_time():
    d,s,before=fixture();old=s.stat();s.write_bytes(b'changed contents at the same size'.ljust(before['size'],b'!'))
    os.utime(s,ns=(old.st_atime_ns,old.st_mtime_ns))
    temp=d/'.photofusion-test.part'
    try:io.stage_copy(s,temp,before)
    except io.FileChanged:pass
    else:raise AssertionError('An old checksum accepted changed contents')
    assert s.read_bytes().startswith(b'changed contents')
    assert not (d/'committed.jpg').exists()


for name,action in [
    ('OS destination collision preserves both files',no_replace),
    ('OS same-volume move preserves identity and bytes',real_move),
    ('Staged copy and committed-source cleanup preserve exact bytes',copy_and_cleanup),
    ('Windows extended-length cleanup parks and removes a committed source',long_cleanup_path),
    ('Windows extended-length copy records ownership and resolves the actual temporary name',long_copy_ownership),
    ('A new file at the source name is retained',source_replaced),
    ('An unknown recovery file is retained',foreign_recovery_file),
    ('Injected creation after parking preserves new contents',new_source_after_park),
    ('Injected change before parking is restored',changed_during_park),
    ('Changed bytes with restored timestamps fail checksum validation',content_changed_with_restored_time),
]:check(name,action)
cross=None
if args.cross_volume_work:
    parent=distinct_volume_root(args.cross_volume_work,work)
    destination=parent/str(uuid.uuid4());destination.mkdir()
    d,s,before=fixture();assert s.stat().st_dev!=destination.stat().st_dev,'Expected distinct actual volumes'
    temporary=destination/'.photofusion-cross.part';target=destination/'copied.jpg'
    io.stage_copy(s,temporary,before);io.rename_no_replace(temporary,target)
    assert io.matches(s,before) and io.matches(target,before,False)
    io.remove_original(s,d/'.photofusion-cleanup',before)
    assert not s.exists() and io.matches(target,before,False)
    cross=dict(passed=True,separateActualVolumes=True,bytes=target.stat().st_size,sourceDevice=before['device'],targetDevice=target.stat().st_dev)
    checks.append('Actual distinct-volume staging and cleanup')
report=dict(passed=True,checks=checks,platform=sys.platform,controlledRaceInjections=2,
             longPathBoundary='passed' if os.name=='nt' else 'skipped_non_windows',crossVolume=cross,
            personalPhotoWrites=False,scope='Actual OS file primitives on generated work files; two separately identified controlled race injections. No full desktop/API/device claim.')
(work/'report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
print('PASS file primitive checks; only generated work fixtures were used',flush=True)
