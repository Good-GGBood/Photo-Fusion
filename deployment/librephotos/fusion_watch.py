"""Bounded change hints from already-bundled watchfiles1.3; never a job queue.

The existing semantic queue remains the only executor. A periodic bounded
repair pass remains authoritative when hints are lost, unavailable or full.
"""
from collections import OrderedDict
import os
import threading
import time

MAX_ROOTS=128
MAX_HINTS=4096

def ordinary(path):
    path=str(path)
    if path.startswith('\\\\?\\UNC\\'):return '\\\\'+path[8:]
    return path[4:] if path.startswith('\\\\?\\') else path

def key(path):return os.path.normcase(os.path.normpath(os.path.abspath(ordinary(path))))

def original(path):return os.path.normpath(os.path.abspath(ordinary(path)))

def inside(path,root):return path==root or path.startswith(root.rstrip('\\/')+os.sep)

def native_events(*paths,stop_event,on_backend=None,**options):
    """Documented RustNotify API; refuse a recursive polling fallback."""
    from watchfiles._rust_notify import RustNotify
    # Registration runs on the watcher thread. Some native backends accept a
    # missing root without reporting a watch, so do not publish false readiness.
    for path in paths:
        if not os.path.isdir(path):raise FileNotFoundError(path)
    with RustNotify(list(paths),False,False,300,True,False) as watcher:
        backend=repr(watcher)
        if 'Poll' in backend or 'Recommended(' not in backend:raise RuntimeError('Native file notifications unavailable')
        if on_backend:on_backend('ReadDirectoryChangesWatcher' if 'ReadDirectoryChangesWatcher' in backend else 'RecommendedNativeWatcher')
        yield set()  # constructor has registered paths before readiness is set
        while not stop_event.is_set():
            changes=watcher.watch(300,50,500,stop_event)
            if isinstance(changes,set):yield changes
            elif changes=='timeout':yield set()
            elif changes in ('stop','signal'):break
            else:raise RuntimeError('Invalid native file notification response')

class Hints:
    def __init__(self,watch=None):
        self.lock=threading.RLock();self.condition=threading.Condition(self.lock)
        self.roots={};self.watched=();self.watch_paths=();self.ambiguous=set();self.revision=0;self.sequence=0
        self.pending=OrderedDict();self.overflow={};self.stop_event=None;self.closed=False
        self.ready=False;self.error=None;self.thread=None;self.watch=watch;self.backend=None

    def configure(self,libraries):
        spellings={};per_library={}
        for lib,paths in libraries.items():
            per_library[lib]=[]
            for path in paths:
                path=original(path);normalized_path=key(path)
                spellings.setdefault(normalized_path,set()).add(path)
                per_library[lib].append(normalized_path)
        normalized={lib:tuple(sorted(set(paths))) for lib,paths in per_library.items()}
        all_roots=sorted({p for paths in normalized.values() for p in paths},key=lambda p:(len(p),p));selected=[]
        for path in all_roots:
            if not any(inside(path,parent) for parent in selected):selected.append(path)
        selected=tuple(selected[:MAX_ROOTS])
        watch_paths=tuple(sorted(spellings[path])[0] for path in selected)
        ambiguous={lib for lib,paths in normalized.items() if any(len(spellings[path])>1 for path in paths)}
        with self.condition:
            if normalized==self.roots and selected==self.watched and watch_paths==self.watch_paths and ambiguous==self.ambiguous:return
            self.roots=normalized;self.watched=selected;self.watch_paths=watch_paths;self.ambiguous=ambiguous;self.revision+=1;self.ready=False
            self.pending=OrderedDict((k,v) for k,v in self.pending.items() if k[0] in normalized and any(inside(k[1],root) for root in normalized[k[0]]))
            self.overflow={lib:seq for lib,seq in self.overflow.items() if lib in normalized}
            for lib,paths in normalized.items():
                if any(not any(inside(path,parent) for parent in selected) for path in paths):self._overflow(lib)
                # Case-sensitive Windows directories can hold two spellings
                # with the same normalized key. Do not silently trust one watch.
                if lib in ambiguous:self._overflow(lib)
            if self.stop_event:self.stop_event.set()
            if self.thread is None and selected:
                self.thread=threading.Thread(target=self._run,name='PhotoFusionFileHints',daemon=True);self.thread.start()
            self.condition.notify_all()

    def _overflow(self,lib):
        self.sequence+=1;self.overflow[lib]=self.sequence

    def changed(self,changes):
        with self.lock:
            for _,path in changes:
                spelling=original(path);path=key(spelling)
                for lib,roots in self.roots.items():
                    if not any(inside(path,root) for root in roots):continue
                    self.sequence+=1;hint=(lib,path)
                    previous=self.pending.get(hint)
                    if previous and previous[2]!=spelling:
                        # Different case-preserved names may be different files
                        # in a Windows case-sensitive directory.
                        self._overflow(lib)
                    self.pending[hint]=(self.sequence,time.monotonic(),spelling);self.pending.move_to_end(hint)
                    while len(self.pending)>MAX_HINTS:
                        (lost,_),_=self.pending.popitem(last=False);self._overflow(lost)

    def snapshot(self,lib,limit=16):
        with self.lock:
            # Rotate selected hints even if they are not yet eligible for ack.
            # Otherwise a stream of newer events can indefinitely hide older
            # entries, while an unmatched oldest entry can block a FIFO queue.
            selected=[k for k in self.pending if k[0]==lib][:max(0,limit)]
            rows=[(self.pending[k][2],self.pending[k][0],self.pending[k][1]) for k in selected]
            for k in selected:self.pending.move_to_end(k)
            covered=all(any(inside(root,parent) for parent in self.watched) for root in self.roots.get(lib,()))
            return rows,self.overflow.get(lib),self.ready and self.error is None and covered and lib not in self.ambiguous

    def ack(self,lib,rows,overflow):
        with self.lock:
            for path,seq,_ in rows:
                normalized=key(path)
                if (current:=self.pending.get((lib,normalized))) and current[0]==seq:self.pending.pop((lib,normalized),None)
            if overflow is not None and self.overflow.get(lib)==overflow:self.overflow.pop(lib,None)

    def close(self):
        with self.condition:
            self.closed=True
            if self.stop_event:self.stop_event.set()
            self.condition.notify_all()
        if self.thread:self.thread.join(timeout=2)

    def _run(self):
        if self.watch is None:self.watch=native_events
        while True:
            with self.condition:
                while not self.closed and not self.watched:self.condition.wait()
                if self.closed:return
                paths=self.watch_paths;revision=self.revision;stop=threading.Event();self.stop_event=stop;self.ready=False
            failed=False
            try:
                def backend(value):
                    with self.lock:self.backend=value
                started=time.monotonic()
                for changes in self.watch(*paths,stop_event=stop,on_backend=backend):
                    with self.lock:
                        if revision!=self.revision:stop.set();break
                        self.ready=True;self.error=None
                    if changes:self.changed(changes)
                    # A root which was missing or inaccessible when registered
                    # gets another opportunity after mount/permission recovery.
                    if time.monotonic()-started>=300:stop.set()
                    if stop.is_set():break
                if not stop.is_set():raise RuntimeError('Native file watcher stopped')
            except Exception as error:
                failed=True
                with self.lock:
                    self.error=type(error).__name__
                    for lib in self.roots:self._overflow(lib)
            finally:
                with self.lock:self.ready=False;self.stop_event=None
            with self.condition:
                if self.closed:return
                if failed and revision==self.revision:self.condition.wait(timeout=10)

_pool=None
_owner=None
_pool_lock=threading.Lock()
def pool(owner):
    global _pool,_owner
    with _pool_lock:
        if _owner!=str(owner):
            if _pool:_pool.close()
            _pool=Hints();_owner=str(owner)
        return _pool
