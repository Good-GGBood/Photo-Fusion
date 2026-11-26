"""Version/lease guards for the EXISTING shared semantic queue and afiles index.

No photo directory, vector store, model or executor is duplicated here. Native
code renders originals and runs the loaded image encoder. Host receipts retain
only source/provenance keys; legacy vectors are preserved during migration.
"""
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import struct
import threading
import time
import uuid
from fusion_native import NativeUnavailable, call, image_analysis
from fusion_media import VIDEO
import fusion_analysis_plan as plans

HEX=re.compile('[a-f0-9]{64}')
SCHEDULER_KEY='native_semantic_last_turn'
ELIGIBLE="""kind='semantic' AND cancel=0 AND state IN ('pending','running')
 AND ((state='pending' AND updated<=?) OR (state='running' AND updated<?))"""

def schema(cat):
    with cat.state() as c:
        c.execute('BEGIN IMMEDIATE')
        columns={r[1] for r in c.execute('PRAGMA table_info(analysis_seen)')}
        for name,kind in [('source_key','TEXT'),('vision_key','TEXT'),('vector_key','TEXT'),('content_sha256','TEXT'),('provenance','TEXT'),('updated','INTEGER')]:
            if name not in columns:c.execute(f'ALTER TABLE analysis_seen ADD COLUMN {name} {kind}')

def _json(value):return json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=True)
def _hash(value):return hashlib.sha256(_json(value).encode()).hexdigest()

def _valid_vector(blob):
    if not isinstance(blob,bytes) or len(blob)%4 or not 4<=len(blob)<=4096*4:return False
    values=struct.unpack('<'+'f'*(len(blob)//4),blob)
    return all(math.isfinite(v) for v in values) and any(values)

def signature(photo):
    from fusion_file_io import stat_key,_regular
    path=Path(photo['path']);stat=path.stat(follow_symlinks=False)
    if not _regular(stat):raise ValueError('分析只读取普通本地原片')
    key=stat_key(path)
    if (key['size'],int(stat.st_mtime))!=(photo['size'],photo['modified_at']):raise ValueError('磁盘原片已变化，请先刷新电脑图库')
    if os.name=='nt':
        from fusion_windows_files import change_time
        key['change_time']=change_time(path)
    else:key['change_time']=stat.st_ctime_ns
    return {k:str(v) for k,v in key.items()}

def item(photo):
    value=dict(v=2,id=photo['id'],incarnation=photo['incarnation'],folder=photo['folder_id'],name=photo['name'],size=photo['size'],mtime=photo['modified_at'],orientation=photo.get('e_orientation') or 1)
    try:value['stat']=signature(photo)
    except (OSError,ValueError) as error:value['source_error']=str(error)[:400]
    value['source_key']=_hash(value)
    return value

def _photos(cat,library,only_id=None):
    return [p for p in cat.photos({'libraries':json.dumps([library])},only_id=only_id) if p['file_type']!=VIDEO and not p['folder_search_excluded']]

def _catalog_origin(cat,library):
    from fusion_file_io import stat_key
    lib=next((lib for lib in cat.config['libraries'] if lib['id']==library),None)
    if not lib:raise ValueError('分析图库已移除，已停止旧任务')
    path=Path(lib['database'])
    if not path.is_file():raise NativeUnavailable('分析图库暂时不可用，恢复后会继续原任务')
    identity=stat_key(path)
    with cat.db(library) as c:generation=c.execute('SELECT generation FROM fusion_discovery_policy WHERE id=1').fetchone()[0]
    return _json([str(path.absolute()),str(identity['device']),str(identity['inode']),generation])

def planning(cat,identifier):
    with cat.state() as c:
        row=plans.head(c,identifier)
        return bool(row and row['state'] in ('pending','running') and not row['plan_ready'])

def enqueue(cat,library,user_id,files=None,automatic=False,subscription=False):
    if library not in {lib['id'] for lib in cat.config['libraries']}:raise ValueError('分析图库不存在')
    high=None;origin=None
    if files is None:
        origin=_catalog_origin(cat,library)
        with cat.db(library) as c:high=c.execute('SELECT COALESCE(MAX(id),0) FROM afiles').fetchone()[0]
        plan=[]
    else:plan=list({p['source_key']:p for p in (item(photo) for photo in files if photo['library']==library and photo['file_type']!=VIDEO and not photo['folder_search_excluded'])}.values())
    with cat.state() as c:
        c.execute('BEGIN IMMEDIATE')
        enabled=c.execute('SELECT value FROM settings WHERE key=?',('native_analysis_enabled',)).fetchone()
        enabled=json.loads(enabled[0]) if enabled else {}
        if not automatic:
            enabled[library]=True;c.execute('INSERT OR REPLACE INTO settings VALUES (?,?)',('native_analysis_enabled',json.dumps(enabled)))
        if subscription and not enabled.get(library):return None
        if high is None and not plan:return None
        running=c.execute("SELECT id FROM analysis_jobs WHERE library=? AND kind='semantic' AND state IN ('pending','running') AND cancel=0 ORDER BY id LIMIT 1",(library,)).fetchone()
        if running:
            identifier=running['id'];plans.ensure(c,identifier);row=plans.head(c,identifier)
            if high is not None:
                if row['origin'] and row['origin']!=origin:raise ValueError('图库来源已变化，请先取消旧分析任务')
                c.execute('UPDATE analysis_plans SET ready=0,high_id=?,scan_id=?,origin=? WHERE job_id=?',(high if row['plan_ready'] else max(high,row['high_id']),0 if row['plan_ready'] else row['scan_id'],origin,identifier))
        else:
            now=int(time.time())
            identifier=c.execute("INSERT INTO analysis_jobs(job_id,library,user_id,state,created,updated,payload) VALUES (?,?,?,'pending',?,?,'[]')",(str(uuid.uuid4()),library,user_id,now,now)).lastrowid
            plans.create(c,identifier,high,origin)
        plans.append(c,identifier,plan)
        return plans.head(c,identifier,public=True)

def automatic(cat,user_id):
    enabled=cat.setting('native_analysis_enabled') or {}
    from fusion_discovery import configure,begin,complete
    allowed={lib['id'] for lib in cat.config['libraries'] if enabled.get(lib['id'])}
    observer=configure(cat,allowed)
    if not allowed:return
    # Persist and safely register new notification candidates before checking
    # semantic-job occupancy. A long manual analysis must not lose new files.
    try:
        from fusion_discovery_registration import automatic as register_candidates
        register_candidates(cat,observer,allowed)
    except (OSError,sqlite3.Error,ValueError):
        # The existing semantic queue remains available; a later bounded pass
        # retries durable candidates after database or source recovery.
        pass
    with cat.state() as c:
        busy={row[0] for row in c.execute("SELECT DISTINCT library FROM analysis_jobs WHERE kind='semantic' AND state IN ('pending','running') AND cancel=0")}
    allowed-=busy
    if not allowed:return
    try:model=call(cat.config,'status').get('vision_key')
    except NativeUnavailable:
        # Discovery must not prevent the existing pending step below it from
        # recording its own retryable engine failure and retaining its cursor.
        return
    # An idle/unloaded engine does not justify touching existing vectors.
    # Pending/manual analysis loads the existing engine on its normal path.
    if not isinstance(model,str) or not HEX.fullmatch(model):return
    for library in cat.config['libraries']:
        lib=library['id']
        if lib not in allowed:continue
        try:plan=begin(cat,lib,model,observer)
        except (OSError,sqlite3.Error,ValueError):continue
        photos=[p for p in cat.photos({'libraries':json.dumps([lib])},only_ids=plan['ids']) if p['file_type']!=VIDEO and not p['folder_search_excluded']]
        if not photos:
            complete(cat,plan,observer);continue
        ids=[p['id'] for p in photos];marks=','.join('?' for _ in ids)
        with cat.state() as c:seen={r['file_id']:dict(r) for r in c.execute(f'SELECT * FROM analysis_seen WHERE library=? AND file_id IN ({marks})',[lib,*ids])}
        with cat.db(lib) as c:vectors={r['id']:r['embeds'] for r in c.execute(f'SELECT id,embeds FROM afiles WHERE id IN ({marks})',ids)}
        hashes={id:hashlib.sha256(blob).hexdigest() if blob else None for id,blob in vectors.items()}
        current=[(p,item(p)) for p in photos];keys=[v['source_key'] for _,v in current];key_marks=','.join('?' for _ in keys)
        with cat.state() as c:
            failed={r[0] for r in c.execute(f'''WITH recent AS (
              SELECT id,CASE WHEN json_valid(errors) AND json_type(errors)='array' THEN errors ELSE '[]' END AS errors
              FROM analysis_jobs WHERE library=? AND kind='semantic' AND state='failed' AND finished>?
              ORDER BY id DESC LIMIT 100)
              SELECT json_extract(e.value,'$.source_key') FROM recent j,json_each(j.errors) e
              WHERE json_extract(e.value,'$.source_key') IN ({key_marks})
              UNION SELECT e.source_key FROM recent j JOIN analysis_plan_errors e ON e.job_id=j.id
              WHERE e.source_key IN ({key_marks})''',[lib,int(time.time())-60,*keys,*keys])}
        changed=[]
        for p,current in current:
            previous=seen.get(p['id'])
            if current['source_key'] in failed:continue
            if previous and previous['source_key']==current['source_key'] and previous['vision_key']==model and hashes.get(p['id'])==previous['vector_key']:
                if not previous['error'] or (previous.get('updated') or 0)>time.time()-60:continue
            # Upgrade old successful receipts without rewriting the native
            # vector. Provenance explicitly says this is a retained legacy
            # vector, rather than claiming it was freshly checked by this job.
            if previous and previous['source_key'] is None and not previous['error'] and (previous['size'],previous['mtime'])==(p['size'],p['modified_at']) and not current.get('source_error'):
                old=vectors.get(p['id'])
                if _valid_vector(old):
                    with cat.state() as c:c.execute("UPDATE analysis_seen SET source_key=?,vision_key=?,vector_key=?,provenance='legacy-retained',updated=? WHERE library=? AND file_id=? AND source_key IS NULL",(current['source_key'],model,hashlib.sha256(old).hexdigest(),int(time.time()),lib,p['id']))
                    continue
            changed.append(p)
        if changed:enqueue(cat,lib,user_id,changed,automatic=True,subscription=True)
        complete(cat,plan,observer)

def _latest(cat,library,planned):
    if not isinstance(planned,dict) or type(planned.get('id')) is not int or planned['id']<=0:raise ValueError('分析任务照片编号无效')
    photos=_photos(cat,library,planned['id'])
    if len(photos)!=1:raise ValueError('照片已隐藏、回收、排除或移出分析范围')
    photo=photos[0]
    if planned.get('v')!=2 or item(photo)['source_key']!=planned.get('source_key'):raise ValueError('照片身份、原片或显示方式已变化，未使用旧任务')
    if planned.get('source_error'):raise ValueError(planned['source_error'])
    return photo

def _content(photo):
    from fusion_file_io import fingerprint
    return fingerprint(photo['path'])['sha256']

def _active(c,row,lease):
    current=plans.head(c,row['id'])
    return current if current and current['lease']==lease and current['state']=='running' and not current['cancel'] else None

def _prepare(cat,row,lease):
    if _catalog_origin(cat,row['library'])!=row['origin']:raise ValueError('图库来源已变化，已停止旧分析任务')
    with cat.db(row['library']) as c:ids=[r[0] for r in c.execute('SELECT id FROM afiles WHERE id>? AND id<=? ORDER BY id LIMIT ?',(row['scan_id'],row['high_id'],plans.BATCH))]
    photos=cat.photos({'libraries':json.dumps([row['library']])},only_ids=ids,library_id=row['library'])
    values=[item(p) for p in photos if p['file_type']!=VIDEO and not p['folder_search_excluded']]
    if _catalog_origin(cat,row['library'])!=row['origin']:raise ValueError('图库来源在准备期间变化，未提交旧任务')
    with cat.state() as c:
        c.execute('BEGIN IMMEDIATE')
        if not _active(c,row,lease):return
        plans.append(c,row['id'],values)
        # A simultaneous manual request may extend the high-water mark.
        current=plans.head(c,row['id']);scan=ids[-1] if ids else row['high_id']
        ready=scan>=current['high_id'] or len(ids)<plans.BATCH and current['high_id']==row['high_id']
        c.execute('UPDATE analysis_plans SET scan_id=?,ready=? WHERE job_id=?',(scan,int(ready),row['id']))
        done=ready and current['cursor']>=current['plan_count'];now=int(time.time())
        state=('failed' if current['plan_errors'] else 'done') if done else 'pending'
        c.execute('UPDATE analysis_jobs SET state=?,updated=?,finished=?,last_error=NULL,lease=NULL WHERE id=? AND lease=? AND cancel=0',(state,now,now if done else None,row['id'],lease))

def _encode(cat,photo,content):
    preview=call(cat.config,'semantic_preview',dict(library=photo['library'],file_id=photo['id'],size=photo['size'],mtime=photo['modified_at'],incarnation=photo['incarnation'],content_sha256=content))
    if preview.get('error'):raise ValueError(preview['error'])
    cache=Path(cat.config['cachePath']).resolve()/'native-media';path=Path(preview.get('path','')).resolve()
    if not path.is_relative_to(cache) or not path.is_file() or path.stat().st_size>16*1024*1024:raise ValueError('原片预览无效')
    vector,vision=image_analysis(cat.config,path.read_bytes())
    if not isinstance(vision,str) or not HEX.fullmatch(vision):raise NativeUnavailable('电脑图像模型版本不可用，请使用新版桌面服务')
    return struct.pack('<'+'f'*len(vector),*vector),vision

def _next_turn(c,now):
    saved=c.execute('SELECT value FROM settings WHERE key=?',(SCHEDULER_KEY,)).fetchone()
    try:last=json.loads(saved[0]) if saved else 0
    except (ValueError,TypeError):last=0
    if type(last) is not int or not 0<=last<2**63:last=0
    # Advance one existing task at a time, even when another library has a
    # much larger preparation/encoding plan. The cursor shares the lease txn.
    row=c.execute('SELECT id FROM analysis_jobs WHERE '+ELIGIBLE+' AND id>? ORDER BY id LIMIT 1',(now,now-120,last)).fetchone()
    if row is None:
        row=c.execute('SELECT id FROM analysis_jobs WHERE '+ELIGIBLE+' AND id<=? ORDER BY id LIMIT 1',(now,now-120,last)).fetchone()
    if row:
        c.execute('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',(SCHEDULER_KEY,str(row['id'])))
    return row


def step(cat):
    now=int(time.time());lease=uuid.uuid4().hex
    with cat.state() as c:
        c.execute('BEGIN IMMEDIATE')
        row=_next_turn(c,now)
        if not row:return False
        try:plans.ensure(c,row['id'])
        except ValueError as error:
            c.execute("UPDATE analysis_jobs SET state='failed',last_error=?,finished=?,updated=?,lease=NULL WHERE id=?",(str(error)[:400],now,now,row['id']));return True
        row=plans.head(c,row['id']);c.execute("UPDATE analysis_jobs SET state='running',lease=?,started=COALESCE(started,?),updated=? WHERE id=?",(lease,now,now,row['id']))
    stop=threading.Event()
    def heartbeat():
        while not stop.wait(10):
            try:
                with cat.state() as c:
                    if not c.execute("UPDATE analysis_jobs SET updated=? WHERE id=? AND lease=? AND state='running' AND cancel=0",(int(time.time()),row['id'],lease)).rowcount:return
            except Exception:pass
    thread=threading.Thread(target=heartbeat,name='SharedSemanticLease',daemon=True);thread.start()
    cursor=row['cursor'];error=None;blob=None;content=None;vision=None;provenance=None;planned=None
    try:
        if row['origin'] and _catalog_origin(cat,row['library'])!=row['origin']:raise ValueError('图库来源已变化，已停止旧分析任务')
        if not row['plan_ready']:
            _prepare(cat,row,lease);return True
        with cat.state() as c:planned=plans.item(c,row['id'],cursor)
        if planned is None and cursor<row['plan_count']:raise ValueError('分析任务条目丢失，已停止该任务')
        if planned is not None:
            photo=_latest(cat,row['library'],planned);content=_content(photo)
            with cat.db(row['library']) as c:before=c.execute('SELECT embeds FROM afiles WHERE id=?',(photo['id'],)).fetchone()[0]
            with cat.state() as c:seen=c.execute('SELECT * FROM analysis_seen WHERE library=? AND file_id=?',(row['library'],photo['id'])).fetchone()
            vision=call(cat.config,'status').get('vision_key')
            encoded=None
            if not isinstance(vision,str) or not HEX.fullmatch(vision):encoded,vision=_encode(cat,photo,content)
            retain=_valid_vector(before) and (not seen or seen['source_key'] is None and (seen['size'],seen['mtime'])==(planned['size'],planned['mtime']) or seen['source_key']==planned['source_key'] and (seen['content_sha256']==content or seen['provenance']=='legacy-retained' and seen['content_sha256'] is None) and seen['vision_key']==vision and seen['vector_key']==hashlib.sha256(before).hexdigest())
            if retain:
                blob=before;provenance='legacy-retained' if not seen or not seen['content_sha256'] else seen['provenance']
            else:
                if encoded is None:encoded,vision=_encode(cat,photo,content)
                blob=encoded;provenance='native-original'
            # Holding the existing file guard at COMMIT only avoids recursively
            # locking it through the native renderer. Inference holds no SQL
            # write lock; cancel and new uploads remain responsive.
            from fusion_file_coord import exclusive
            database=next(l['database'] for l in cat.config['libraries'] if l['id']==row['library'])
            with exclusive(database,wait_seconds=5),cat.state() as state:
                state.execute('BEGIN IMMEDIATE')
                if not _active(state,row,lease):return True
                current=_latest(cat,row['library'],planned)
                if _content(current)!=content:raise ValueError('原片在分析期间变化，未写入旧分析结果')
                # The catalog transaction prevents ID reuse/visibility edits
                # between the final read and the vector update. No other photo
                # metadata is overwritten.
                with cat.db(row['library'],True) as db:
                    db.execute('BEGIN IMMEDIATE')
                    identity=db.execute('SELECT i.token,a.embeds,a.folder_id,a.name,a.size,a.modified_at,CASE WHEN COALESCE(a.e_orientation,0)=0 THEN 1 ELSE a.e_orientation END,COALESCE(s.hidden,0),COALESCE(s.trashed,0) FROM afiles a JOIN fusion_file_incarnations i ON i.file_id=a.id LEFT JOIN fusion_photo_state s ON s.file_id=a.id WHERE a.id=?',(planned['id'],)).fetchone()
                    if not identity or tuple(identity)[0:1]+tuple(identity)[2:]!=(planned['incarnation'],planned['folder'],planned['name'],planned['size'],planned['mtime'],planned['orientation'],0,0):raise ValueError('照片身份或可见状态已变化，未写入旧分析结果')
                    if identity['embeds']!=before:raise ValueError('原图库分析结果已更新，未覆盖较新的向量')
                    # Check the source and folder policies again while catalog
                    # writes are locked, using this SAME connection below.
                    if not _eligible_db(db,planned['id']):raise ValueError('照片所在目录已从搜索中排除')
                    if signature(current)!=planned['stat']:raise ValueError('原片在提交前变化，未写入旧分析结果')
                    if blob!=before:db.execute('UPDATE afiles SET embeds=? WHERE id=?',(blob,planned['id']))
                state.execute('INSERT INTO analysis_seen(library,file_id,size,mtime,error,source_key,vision_key,vector_key,content_sha256,provenance,updated) VALUES (?,?,?,?,NULL,?,?,?,?,?,?) ON CONFLICT(library,file_id) DO UPDATE SET size=excluded.size,mtime=excluded.mtime,error=NULL,source_key=excluded.source_key,vision_key=excluded.vision_key,vector_key=excluded.vector_key,content_sha256=excluded.content_sha256,provenance=excluded.provenance,updated=excluded.updated',(row['library'],planned['id'],planned['size'],planned['mtime'],planned['source_key'],vision,hashlib.sha256(blob).hexdigest(),content,provenance,int(time.time())))
        _finish(cat,row,lease,planned,error)
    except NativeUnavailable as failure:
        with cat.state() as c:c.execute("UPDATE analysis_jobs SET state='pending',updated=?,last_error=?,lease=NULL WHERE id=? AND lease=? AND state='running' AND cancel=0",(int(time.time())+3,str(failure)[:600],row['id'],lease))
        raise
    except Exception as failure:
        error=str(failure)[:400]
        _finish(cat,row,lease,planned,error)
    finally:stop.set();thread.join(timeout=1)
    return True

def _eligible_db(db,file):
    row=db.execute('''SELECT a.file_type,a.width,a.height,f.path AS folder_path,b.path,b.file_types,b.excluded_folders,b.small_image_filter,
      EXISTS(SELECT 1 FROM afolders x WHERE x.album_id=f.album_id AND x.is_excluded_from_search=1 AND (f.path=x.path OR instr(f.path,x.path || ?)=1)) AS excluded
      FROM afiles a JOIN afolders f ON f.id=a.folder_id JOIN albums b ON b.id=f.album_id WHERE a.id=?''',(os.sep,file)).fetchone()
    if not row or row['excluded'] or row['file_type']==VIDEO:return False
    root=Path(row['path']);folder=Path(row['folder_path'])
    try:parts=folder.relative_to(root).parts
    except ValueError:return False
    return bool(row['file_types'] & {1:1,2:2,3:4}.get(row['file_type'],0)) and (not parts or parts[0] not in json.loads(row['excluded_folders'] or '[]')) and max(row['width'] or 0,row['height'] or 0)>=(row['small_image_filter'] or 0)

def _finish(cat,row,lease,planned,error):
    with cat.state() as c:
        c.execute('BEGIN IMMEDIATE');latest=_active(c,row,lease)
        if not latest:return
        cursor=latest['cursor']
        if planned is not None:
            if error:
                info=planned if isinstance(planned,dict) else {}
                plans.error(c,row['id'],dict(file_id=info.get('id'),source_key=info.get('source_key'),message=error))
                # Never replace a newer success receipt with an older failed
                # source. Errors are retained on the task and retried normally.
                if type(info.get('id')) is int and info['id']>0:
                    c.execute('INSERT INTO analysis_seen(library,file_id,size,mtime,error,source_key,updated) VALUES (?,?,?,?,?,?,?) ON CONFLICT(library,file_id) DO UPDATE SET error=CASE WHEN source_key IS excluded.source_key THEN excluded.error ELSE error END,updated=CASE WHEN source_key IS excluded.source_key THEN excluded.updated ELSE updated END',(row['library'],info['id'],info.get('size'),info.get('mtime'),error,info.get('source_key'),int(time.time())))
            cursor+=1
        elif error:plans.error(c,row['id'],dict(file_id=None,source_key=None,message=error))
        latest=plans.head(c,row['id']);done=planned is None and error is not None or latest['plan_ready'] and cursor>=latest['plan_count'];state=('failed' if latest['plan_errors'] else 'done') if done else 'pending';now=int(time.time())
        c.execute('UPDATE analysis_jobs SET cursor=?,state=?,updated=?,finished=?,last_error=?,lease=NULL WHERE id=? AND lease=? AND cancel=0',(cursor,state,now,now if done else None,error if planned is None else None,row['id'],lease))
