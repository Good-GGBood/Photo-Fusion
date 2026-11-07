"""Face work in the existing durable desktop analysis queue; native inference only."""
import json
import time
import uuid
from fusion_analysis import schema as analysis_schema
from fusion_native import call,NativeUnavailable
from fusion_media import VIDEO


def schema(cat):
    analysis_schema(cat)
    with cat.state() as c:c.execute('CREATE TABLE IF NOT EXISTS face_analysis_seen(library TEXT NOT NULL,file_id INTEGER NOT NULL,size INTEGER NOT NULL,mtime INTEGER NOT NULL,error TEXT,PRIMARY KEY(library,file_id))')


def enqueue(cat,library,user,files=None,cluster_only=False,automatic=False):
    schema(cat)
    if not automatic and not cluster_only:
        enabled=cat.setting('native_faces_enabled') or {};enabled[library]=True;cat.setting('native_faces_enabled',enabled)
    files=[] if cluster_only else cat.photos({'libraries':json.dumps([library])}) if files is None else files
    plan=[dict(id=p['id'],size=p['size'],mtime=p['modified_at']) for p in files if p['library']==library and p['file_type']!=VIDEO and not p['folder_search_excluded']]
    with cat.state() as c:
        c.execute('BEGIN IMMEDIATE')
        if automatic:
            setting=c.execute("SELECT value FROM settings WHERE key='native_faces_enabled'").fetchone()
            if not setting or not json.loads(setting[0]).get(library):return None
        running=c.execute("SELECT * FROM analysis_jobs WHERE kind='faces' AND library=? AND cancel=0 AND state IN ('pending','running') ORDER BY id LIMIT 1",(library,)).fetchone()
        if running:
            # Once graph construction started, additions belong to the next
            # incremental pass. Reusing a completed cluster token would skip them.
            original=json.loads(running['payload'])
            if running['cursor']<len(original):
                known={(p['id'],p['size'],p['mtime']) for p in original}
                original.extend(p for p in plan if (p['id'],p['size'],p['mtime']) not in known)
                c.execute('UPDATE analysis_jobs SET payload=? WHERE id=?',(json.dumps(original),running['id']))
            return dict(c.execute('SELECT * FROM analysis_jobs WHERE id=?',(running['id'],)).fetchone())
        now=int(time.time());identifier=c.execute("INSERT INTO analysis_jobs(job_id,library,user_id,state,created,updated,payload,kind) VALUES (?,?,?,'pending',?,?,?,'faces')",(str(uuid.uuid4()),library,user,now,now,json.dumps(plan))).lastrowid
        return dict(c.execute('SELECT * FROM analysis_jobs WHERE id=?',(identifier,)).fetchone())


def automatic(cat,user):
    schema(cat);enabled=cat.setting('native_faces_enabled') or {}
    for library in cat.config['libraries']:
        lib=library['id']
        if not enabled.get(lib):continue
        with cat.state() as c:
            if c.execute("SELECT 1 FROM analysis_jobs WHERE kind='faces' AND library=? AND state IN ('pending','running') AND cancel=0",(lib,)).fetchone():continue
            seen={row['file_id']:(row['size'],row['mtime']) for row in c.execute('SELECT * FROM face_analysis_seen WHERE library=?',(lib,))}
        photos=cat.photos({'libraries':json.dumps([lib])})
        changed=[p for p in photos if p['file_type']!=VIDEO and not p['folder_search_excluded'] and seen.get(p['id'])!=(p['size'],p['modified_at'])]
        if changed:enqueue(cat,lib,user,changed,automatic=True)


def step(cat):
    schema(cat);now=int(time.time())
    with cat.state() as c:
        c.execute('BEGIN IMMEDIATE')
        row=c.execute("SELECT * FROM analysis_jobs WHERE kind='faces' AND cancel=0 AND (state='pending' OR (state='running' AND updated<?)) ORDER BY id LIMIT 1",(now-120,)).fetchone()
        if not row:return False
        row=dict(row);c.execute("UPDATE analysis_jobs SET state='running',started=COALESCE(started,?),updated=? WHERE id=?",(now,now,row['id']))
    plan=json.loads(row['payload']);errors=json.loads(row['errors']);cursor=row['cursor'];error=None
    try:
        if cursor<len(plan):
            item=plan[cursor]
            current=next(iter(cat.photos({'libraries':json.dumps([row['library']])},only_id=item['id'])),None)
            if not current or current['folder_search_excluded'] or (current['size'],current['modified_at'])!=(item['size'],item['mtime']):
                value=dict(error='照片已隐藏、排除或版本变化，未应用旧分析')
            else:value=call(cat.config,'face_index_photo',dict(library=row['library'],file_id=item['id'],size=item['size'],mtime=item['mtime']))
            if not isinstance(value,dict):raise NativeUnavailable('电脑返回的人脸分析状态无效')
            error=value.get('error')
            if error is not None:
                if not isinstance(error,str):raise NativeUnavailable('电脑返回的人脸错误格式无效')
                errors.append(dict(file_id=item['id'],message=error[:400]))
            elif type(value.get('faces')) is not int or not 0<=value['faces']<=10000 or type(value.get('skipped')) is not bool:
                raise NativeUnavailable('电脑返回的人脸分析结果无效')
            with cat.state() as c:
                c.execute('BEGIN IMMEDIATE')
                latest=c.execute('SELECT cancel FROM analysis_jobs WHERE id=?',(row['id'],)).fetchone()
                if latest['cancel']:return True
                c.execute('INSERT OR REPLACE INTO face_analysis_seen VALUES (?,?,?,?,?)',(row['library'],item['id'],item['size'],item['mtime'],error))
                c.execute("UPDATE analysis_jobs SET cursor=?,errors=?,state='pending',updated=?,last_error=NULL WHERE id=? AND cancel=0",(cursor+1,json.dumps(errors),int(time.time()),row['id']))
        else:
            value=call(cat.config,'face_cluster',dict(library=row['library'],job_id=row['job_id']))
            if not isinstance(value,dict) or value.get('state') not in ('waiting','running','done','failed','cancelled'):raise NativeUnavailable('电脑返回的人物分组状态无效')
            state=value['state'];finished=state in ('done','failed','cancelled')
            if state=='failed':errors.append(dict(message=str(value.get('error') or '人物分组失败')[:400]))
            phase={'graph':'构建人脸关系','iterate':'核对相似人脸','converged':'准备人物分组','assign':'保存人物归属','thumbnail':'更新人物封面'}.get(value.get('phase'),'等待电脑完成人物分组')
            with cat.state() as c:
                c.execute("UPDATE analysis_jobs SET cursor=?,errors=?,state=?,updated=?,finished=?,last_error=? WHERE id=? AND cancel=0",(cursor+int(finished),json.dumps(errors),'failed' if finished and errors else state if finished else 'pending',int(time.time()),int(time.time()) if finished else None,None if finished else phase,row['id']))
    except NativeUnavailable as error:
        with cat.state() as c:c.execute("UPDATE analysis_jobs SET state='pending',updated=?,last_error=? WHERE id=? AND cancel=0",(int(time.time()),str(error)[:600],row['id']))
        raise
    cat.changed()
    return True
