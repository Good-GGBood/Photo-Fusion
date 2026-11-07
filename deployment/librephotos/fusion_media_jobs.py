"""Upload metadata uses the existing native scanner, outside the uploader's file lock."""
import json
from pathlib import Path
import time
import uuid
from fusion_analysis import schema
from fusion_native import NativeUnavailable,call


def candidates(cat,library,identifiers=None):
    """Private rows include MOV companions which the public timeline deliberately hides."""
    target=next((lib for lib in cat.config['libraries'] if lib['id']==library),None)
    if not target:raise ValueError('上传图库不存在')
    root=Path(target['uploadPath']).resolve()
    selected=None if identifiers is None else set(identifiers)
    result=[]
    with cat.db(library) as c:
        query='SELECT a.id,a.size,a.modified_at,a.name,f.path FROM afiles a JOIN afolders f ON f.id=a.folder_id'
        # The worker checks one item; do not scan an entire large catalog for it.
        query+=(' WHERE a.id=?' if selected is not None and len(selected)==1 else '')+' ORDER BY a.id'
        values=tuple(selected) if selected is not None and len(selected)==1 else ()
        for row in c.execute(query,values):
            if selected is not None and row['id'] not in selected:continue
            path=Path(row['path'])/row['name']
            try:
                if not path.resolve().is_relative_to(root):continue
            except OSError:continue
            result.append(dict(id=row['id'],size=row['size'],mtime=row['modified_at']))
    return result


def enqueue(cat,library,user,identifiers=None):
    schema(cat);plan=candidates(cat,library,identifiers)
    if not plan:return None
    with cat.state() as c:
        c.execute('BEGIN IMMEDIATE')
        row=c.execute("SELECT * FROM analysis_jobs WHERE kind='media_metadata' AND library=? AND cancel=0 AND state IN ('pending','running') ORDER BY id LIMIT 1",(library,)).fetchone()
        if row:
            existing=json.loads(row['payload']);known={(p['id'],p['size'],p['mtime']) for p in existing}
            existing.extend(p for p in plan if (p['id'],p['size'],p['mtime']) not in known)
            c.execute('UPDATE analysis_jobs SET payload=? WHERE id=?',(json.dumps(existing),row['id']))
            return dict(c.execute('SELECT * FROM analysis_jobs WHERE id=?',(row['id'],)).fetchone())
        now=int(time.time());identifier=c.execute("INSERT INTO analysis_jobs(job_id,library,user_id,state,created,updated,payload,kind) VALUES(?,?,?,'pending',?,?,?,'media_metadata')",(str(uuid.uuid4()),library,user,now,now,json.dumps(plan))).lastrowid
        return dict(c.execute('SELECT * FROM analysis_jobs WHERE id=?',(identifier,)).fetchone())


def step(cat):
    schema(cat);now=int(time.time())
    with cat.state() as c:
        c.execute('BEGIN IMMEDIATE')
        row=c.execute("SELECT * FROM analysis_jobs WHERE kind='media_metadata' AND cancel=0 AND (state='pending' OR (state='running' AND updated<?)) ORDER BY id LIMIT 1",(now-120,)).fetchone()
        if not row:return False
        row=dict(row);row['lease']=uuid.uuid4().hex
        c.execute("UPDATE analysis_jobs SET state='running',started=COALESCE(started,?),updated=?,lease=? WHERE id=?",(now,now,row['lease'],row['id']))
    plan=json.loads(row['payload']);cursor=row['cursor'];errors=json.loads(row['errors'])
    if cursor<len(plan):
        item=plan[cursor]
        try:
            current=candidates(cat,row['library'],[item['id']])
            if not current or current[0]!=item:result={'error':'上传原片已变化或已移出上传目录'}
            else:result=call(cat.config,'media_index_photo',dict(library=row['library'],file_id=item['id'],size=item['size'],mtime=item['mtime']))
            if not isinstance(result,dict):raise NativeUnavailable('电脑返回的媒体信息无效')
            error=result.get('error')
            if error is not None:
                if not isinstance(error,str):raise NativeUnavailable('电脑返回的媒体错误无效')
                errors.append(dict(file_id=item['id'],message=error[:400]))
            elif result.get('updated') is not True or type(result.get('paired')) is not int:raise NativeUnavailable('电脑返回的媒体处理状态无效')
        except NativeUnavailable as error:
            with cat.state() as c:c.execute("UPDATE analysis_jobs SET state='pending',updated=?,last_error=? WHERE id=? AND lease=? AND cancel=0",(int(time.time()),str(error)[:600],row['id'],row['lease']))
            raise
        with cat.state() as c:
            c.execute('BEGIN IMMEDIATE')
            latest=c.execute('SELECT payload,lease,cancel FROM analysis_jobs WHERE id=?',(row['id'],)).fetchone()
            if latest['lease']!=row['lease'] or latest['cancel']:return True
            cursor+=1;done=cursor>=len(json.loads(latest['payload']));state=('failed' if errors else 'done') if done else 'pending'
            c.execute('UPDATE analysis_jobs SET cursor=?,errors=?,state=?,updated=?,finished=?,last_error=NULL WHERE id=? AND lease=? AND cancel=0',(cursor,json.dumps(errors),state,int(time.time()),int(time.time()) if done else None,row['id'],row['lease']))
    else:
        with cat.state() as c:c.execute("UPDATE analysis_jobs SET state=?,updated=?,finished=? WHERE id=? AND lease=? AND cancel=0",('failed' if errors else 'done',now,now,row['id'],row['lease']))
    cat.changed();return True


def preview(cat,p):
    result=call(cat.config,'media_preview',dict(library=p['library'],file_id=p['id'],size=p['size'],mtime=p['modified_at']))
    if not isinstance(result,dict):raise NativeUnavailable('电脑返回的预览信息无效')
    if result.get('error'):raise ValueError(str(result['error'])[:400])
    root=(Path(cat.config['cachePath'])/'native-media').resolve()
    path=Path(result.get('path','')).resolve()
    if not path.is_relative_to(root) or path.suffix!='.preview' or path.name!=str(result.get('key'))+'.preview':raise NativeUnavailable('电脑返回的预览路径无效')
    if type(result.get('bytes')) is not int or not 0<result['bytes']<=16*1024*1024 or path.stat().st_size!=result['bytes']:raise NativeUnavailable('电脑返回的预览大小无效')
    return path.read_bytes()
