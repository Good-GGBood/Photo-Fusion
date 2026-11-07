"""Recoverable native file jobs; one coordinator shared with desktop scans."""
import json
from pathlib import Path
import threading
import time

from fusion_catalog import Catalog
from fusion_file_coord import FileOperationBusy
from fusion_file_execution import execute, marker_path, marker_owned
from fusion_file_operations import _update, trusted_route
from fusion_file_plan import FileOperationError
from fusion_native import NativeUnavailable

_lock=threading.Lock()
_thread=None
_wake=threading.Event()


def wake():
    _wake.set()


def step(cat, delayed):
    """A busy library does not prevent another library's next job running."""
    progressed=False
    for library in cat.config['libraries']:
        identifier=library['id']
        if not Path(library['database']).is_file():continue
        with cat.db(identifier) as c:
            rows=[dict(r) for r in c.execute("SELECT * FROM fusion_file_operations WHERE phase IN ('queued','prepared','moving','committed','recovering') ORDER BY CASE WHEN phase='queued' THEN 1 ELSE 0 END,id")]
            completed=[dict(r) for r in c.execute("SELECT * FROM fusion_file_operations WHERE phase IN ('done','needs_attention') ORDER BY id DESC")]
        # A receipt may have committed just before process exit. Clear its own
        # scan barrier without replaying completed cleanup or later disk edits.
        if marker_path(cat,identifier).exists():
            owned=next((r for r in rows+completed if marker_owned(cat,identifier,r)),None)
            if owned:
                if owned['phase']=='needs_attention':continue
                rows=[owned]
            elif not rows:continue
        for row in rows:
            key=(identifier,row['id'])
            if delayed.get(key,0)>time.monotonic():continue
            try:
                trusted_route(cat,identifier,row)
                execute(cat,identifier,row['user_id'],row['operation_id'])
                delayed.pop(key,None);progressed=True
            except FileOperationBusy:
                delayed[key]=time.monotonic()+2
            except NativeUnavailable:
                delayed[key]=time.monotonic()+20
            except FileOperationError as error:
                # Imported/restored historical rows cannot execute, and cannot
                # starve freshly authorized work in their new library.
                _update(cat,identifier,row,'needs_attention' if marker_path(cat,identifier).exists() else 'cancelled',
                        error=dict(code=error.code,message=str(error)))
                progressed=True
            except Exception:
                _update(cat,identifier,row,'needs_attention',error=dict(code='recovery_required',message='文件任务需要检查；保留原片与恢复记录，请在文件任务中重试恢复'))
                progressed=True
            break
    return progressed


def start(config):
    global _thread
    with _lock:
        if _thread and _thread.is_alive():return
        def run():
            delayed={}
            while True:
                try:
                    # Same private file as request middleware: revoked access
                    # and removed libraries take effect without service restart.
                    import os
                    path=os.environ.get('PHOTO_FUSION_HOST_CONFIG')
                    current=json.loads(Path(path).read_text(encoding='utf-8')) if path else config
                    progress=step(Catalog(current),delayed)
                except Exception:
                    progress=False
                _wake.wait(.2 if progress else 2);_wake.clear()
        _thread=threading.Thread(target=run,name='PhotoFusionFileOperations',daemon=True)
        _thread.start()
