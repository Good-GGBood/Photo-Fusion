"""Bounded discovery for the existing semantic executor and native index.

Uses the existing global photo revisions, coalesced watchfiles hints and a
fair repair cursor. Only compact cursors live in the existing settings table.
No source vectors, photo copies, second queue or inference are stored here.
"""
from pathlib import Path
import hashlib,json,os,re,sqlite3,time
from fusion_watch import ordinary,pool

PREFIX='native_analysis_discovery_v1.'
BUDGET=64
EVENT_BUDGET=16
TAIL_BUDGET=16
REPAIR_RESERVE=16
EVENT_CANDIDATE_BUDGET=128
MAX_I64=9223372036854775807

def _json(value):return json.dumps(value,sort_keys=True,separators=(',',':'))
def _key(library):return PREFIX+hashlib.sha256(library.encode()).hexdigest()
def _number(value,default=0):return value if type(value) is int and 0<=value<=MAX_I64 else default

def inactive(cat,enabled):
    """Only already-existing discovery cursors are marked inactive on pause."""
    with cat.state() as c:
        for row in c.execute('SELECT key,value FROM settings WHERE key LIKE ?',(PREFIX+'%',)).fetchall():
            try:value=json.loads(row['value'])
            except (ValueError,TypeError):continue
            if isinstance(value,dict) and value.get('library') not in enabled and value.get('active') is True:
                value['active']=False;c.execute('UPDATE settings SET value=? WHERE key=? AND value=?',(_json(value),row['key'],row['value']))
    observer=pool(cat.host_db)
    if not enabled:observer.configure({})
    return observer

def _control(db):
    row=db.execute('SELECT generation,value FROM fusion_discovery_policy WHERE id=1').fetchone()
    if not row or not re.fullmatch('[a-f0-9]{32}',row['generation']) or type(row['value']) is not int:raise ValueError('分析来源版本无效')
    revision=db.execute('SELECT value FROM fusion_catalog_revision WHERE id=1').fetchone()[0]
    return row['generation'],row['value'],revision

def _roots(cat,observer,library,generation,policy,db):
    # Root sets are metadata, not recursive directory scans. Native watch
    # registration and inaccessible-root retries happen on the watcher thread.
    token=(str(cat.host_db),library,generation,policy)
    if getattr(observer,'catalog_tokens',None) is None:observer.catalog_tokens={};observer.catalog_roots={}
    if observer.catalog_tokens.get(library)!=token:
        observer.catalog_tokens[library]=token
        observer.catalog_roots[library]=[ordinary(row[0]) for row in db.execute('SELECT path FROM albums ORDER BY id')]

def configure(cat,enabled):
    observer=inactive(cat,enabled)
    observer.catalog_tokens=getattr(observer,'catalog_tokens',{})
    observer.catalog_roots=getattr(observer,'catalog_roots',{})
    roots={}
    for library in cat.config['libraries']:
        lib=library['id']
        if lib not in enabled:continue
        try:
            with cat.db(lib) as db:
                generation,policy,_=_control(db);_roots(cat,observer,lib,generation,policy,db)
            roots[lib]=observer.catalog_roots[lib]
        except (OSError,sqlite3.Error,ValueError):
            # A missing/offline database must not starve other libraries.
            continue
    observer.configure(roots)
    return observer

def _unicode_prefix(value):
    """SQLite NOCASE folds ASCII only; retain the indexed prefix before Unicode case."""
    for i,ch in enumerate(value):
        if ord(ch)>127 and ch.lower()!=ch.upper():return value[:i]
    return value

def _pattern(prefix):
    return prefix.replace('!','!!').replace('%','!%').replace('_','!_')+'%'

def _path_equal(a,b):
    a=os.path.normpath(ordinary(a));b=os.path.normpath(ordinary(b))
    if '\0' in a or '\0' in b:return False
    if os.name!='nt':return os.path.normcase(a)==os.path.normcase(b)
    import ctypes
    fn=ctypes.windll.kernel32.CompareStringOrdinal
    fn.argtypes=(ctypes.c_wchar_p,ctypes.c_int,ctypes.c_wchar_p,ctypes.c_int,ctypes.c_int)
    fn.restype=ctypes.c_int
    result=fn(a,-1,b,-1,1)
    if not result:raise OSError('Windows path comparison failed')
    return result==2

def _unicode_event_ids(db,parent,name,remaining):
    """Bounded indexed candidates; truncated lookups request a full repair sweep."""
    prefixes={_unicode_prefix(parent)}
    if os.name=='nt':
        extended='\\\\?\\UNC\\'+parent[2:] if parent.startswith('\\\\') else '\\\\?\\'+parent
        prefixes.add(_unicode_prefix(extended))
    folder_rows=[]
    for prefix in sorted(prefixes):
        folder_rows.extend(db.execute('SELECT id,path FROM afolders WHERE path LIKE ? ESCAPE \'!\' ORDER BY path COLLATE NOCASE LIMIT ?',(_pattern(prefix),EVENT_CANDIDATE_BUDGET+1)).fetchall())
    truncated=len(folder_rows)>EVENT_CANDIDATE_BUDGET
    budget=EVENT_CANDIDATE_BUDGET;ids=[];seen=set()
    for folder in folder_rows[:EVENT_CANDIDATE_BUDGET]:
        if not _path_equal(folder[1],parent):continue
        matches=db.execute('SELECT id,name FROM afiles WHERE folder_id=? AND name LIKE ? ESCAPE \'!\' ORDER BY name COLLATE NOCASE LIMIT ?', (folder[0],_pattern(_unicode_prefix(name)),budget+1)).fetchall()
        if len(matches)>budget:truncated=True
        for row in matches[:budget]:
            if _path_equal(row[1],name) and row[0] not in seen:
                ids.append(row[0]);seen.add(row[0])
        budget-=min(len(matches),budget)
        if budget<=0:truncated=True;break
    if len(ids)>remaining:truncated=True
    return ids[:remaining],truncated

def _event_ids(db,hints):
    ids=[];ack=[];repair=False
    for hint in hints:
        path,_,stamp=hint;parent=str(Path(path).parent);name=Path(path).name
        variants={parent}
        if os.name=='nt':
            variants.add('\\\\?\\UNC\\'+parent[2:] if parent.startswith('\\\\') else '\\\\?\\'+parent)
        marks=','.join('?' for _ in variants)
        if _unicode_prefix(parent)!=parent or _unicode_prefix(name)!=name:
            found,truncated=_unicode_event_ids(db,parent,name,EVENT_BUDGET-len(ids))
        else:
            remaining=EVENT_BUDGET-len(ids)
            rows=db.execute(f'SELECT a.id FROM afolders f JOIN afiles a ON a.folder_id=f.id WHERE f.path COLLATE NOCASE IN ({marks}) AND a.name=? COLLATE NOCASE ORDER BY a.id LIMIT ?',[*sorted(variants),name,remaining+1]).fetchall()
            found=[row[0] for row in rows[:remaining]];truncated=len(rows)>remaining
        repair|=truncated
        ids.extend(found)
        if found or truncated or time.monotonic()-stamp>60:ack.append(hint)
        if len(ids)>=EVENT_BUDGET:break
    return ids,ack,repair

def begin(cat,library,model,observer):
    key=_key(library)
    with cat.state() as c:
        row=c.execute('SELECT value FROM settings WHERE key=?',(key,)).fetchone();before=row[0] if row else None
    try:previous=json.loads(before) if before else {}
    except (ValueError,TypeError):previous={}
    if not isinstance(previous,dict):previous={}
    path=next(str(Path(l['database']).absolute()) for l in cat.config['libraries'] if l['id']==library)
    with cat.db(library) as db:
        db.execute('BEGIN DEFERRED');generation,policy,revision=_control(db)
        reset=previous.get('v')!=1 or previous.get('generation')!=generation or previous.get('database')!=path or previous.get('vision_key')!=model or previous.get('active') is not True or _number(previous.get('delta_revision'))>revision
        state=dict(v=1,library=library,database=path,generation=generation,vision_key=model,active=True,
                   policy=policy,observed_revision=0,delta_revision=0,delta_id=0,sweep_id=0,repeat_sweep=False,sweep_after=0)
        if not reset:
            for name in ['observed_revision','delta_revision','delta_id','sweep_id','sweep_after']:state[name]=_number(previous.get(name))
            state['repeat_sweep']=previous.get('repeat_sweep') is True
            if previous.get('policy')!=policy:
                if state['sweep_after']>0:state['sweep_after']=0;state['sweep_id']=0
                else:state['repeat_sweep']=True
        hints,overflow,healthy=observer.snapshot(library,EVENT_BUDGET)
        if overflow is not None:
            if state['sweep_after']>0:state['sweep_after']=0;state['sweep_id']=0
            else:state['repeat_sweep']=True
        ids,ack,event_repair=_event_ids(db,hints);selected=set(ids)
        if event_repair:
            if state['sweep_after']>0:state['sweep_after']=0;state['sweep_id']=0
            else:state['repeat_sweep']=True
        if revision>state['observed_revision']:
            tail=db.execute('SELECT file_id FROM fusion_photo_versions WHERE value>? ORDER BY value DESC,file_id DESC LIMIT ?',(state['observed_revision'],TAIL_BUDGET)).fetchall()
            ids.extend(r[0] for r in tail if r[0] not in selected);selected.update(r[0] for r in tail)
            state['observed_revision']=revision
        delta_limit=max(0,BUDGET-REPAIR_RESERVE-len(selected))
        delta=db.execute('SELECT value,file_id FROM fusion_photo_versions WHERE (value,file_id)>(?,?) ORDER BY value,file_id LIMIT ?',(state['delta_revision'],state['delta_id'],delta_limit)).fetchall()
        ids.extend(r['file_id'] for r in delta if r['file_id'] not in selected);selected.update(r['file_id'] for r in delta)
        if delta:state['delta_revision'],state['delta_id']=delta[-1]['value'],delta[-1]['file_id']
        if delta_limit and len(delta)<delta_limit:state['delta_revision'],state['delta_id']=revision,MAX_I64
        remaining=BUDGET-len(selected);now=int(time.time())
        if remaining and (not healthy or state['sweep_after']<=now):
            marks=','.join('?' for _ in selected)
            query='SELECT id FROM afiles WHERE id>?'+(f' AND id NOT IN ({marks})' if selected else '')+' ORDER BY id LIMIT ?'
            repair=db.execute(query,[state['sweep_id'],*sorted(selected),remaining]).fetchall()
            ids.extend(r[0] for r in repair);selected.update(r[0] for r in repair)
            if repair:state['sweep_id']=repair[-1][0]
            if len(repair)<remaining:
                state['sweep_id']=0
                state['sweep_after']=0 if state['repeat_sweep'] or not healthy else now+30
                state['repeat_sweep']=False
    assert len(selected)<=BUDGET
    return dict(key=key,before=before,after=state,ids=list(dict.fromkeys(ids)),ack=ack,overflow=overflow,generation=generation,library=library)

def complete(cat,plan,observer):
    # Enqueue/legacy-receipt work happens BEFORE this cursor checkpoint. A
    # process exit never advances discovery past an unpublished durable job.
    try:
        with cat.db(plan['library']) as db:
            if _control(db)[0]!=plan['generation']:return False
    except (OSError,sqlite3.Error,ValueError):return False
    with cat.state() as c:
        c.execute('BEGIN IMMEDIATE')
        enabled=c.execute('SELECT value FROM settings WHERE key=?',('native_analysis_enabled',)).fetchone()
        if not enabled or not json.loads(enabled[0]).get(plan['library']):return False
        current=c.execute('SELECT value FROM settings WHERE key=?',(plan['key'],)).fetchone()
        if (current[0] if current else None)!=plan['before']:return False
        after=_json(plan['after'])
        if after!=plan['before']:c.execute('INSERT OR REPLACE INTO settings VALUES (?,?)',(plan['key'],after))
    observer.ack(plan['library'],plan['ack'],plan['overflow']);return True
