"""Metadata-free video preparation in the existing durable desktop job queue."""
import json
import os
import hashlib
import re
from pathlib import Path
import subprocess
import tempfile
import time
import uuid
from fusion_analysis import schema
from fusion_shares import Sharing
from fusion_share_media import source,preview_key,preview_path,unchanged
from fusion_file_io import _stat_key

class LostLease(Exception):pass

def copy_embedded(spec,input_path,heartbeat):
    """Copy a validated embedded range to a private preview input file."""
    with open(spec['path'],'rb') as source_file,input_path.open('xb') as output:
        if _stat_key(os.fstat(source_file.fileno()),fd=source_file.fileno())!=spec['stat_key']:
            raise OSError('embedded video changed before extraction')
        expected=spec.get('source_sha256');remaining=spec.get('length')
        if expected is not None:
            if not isinstance(expected,str) or not re.fullmatch('[a-f0-9]{64}',expected) or type(remaining) is not int or remaining<=0:
                raise OSError('embedded video fingerprint is invalid')
            # Hash the very same bytes used for extraction in one pass. A
            # changed source cannot publish a preview under an old digest.
            source_file.seek(0);digest=hashlib.sha256();position=0;end=spec['offset']+remaining;copied=0
            while data:=source_file.read(1024*1024):
                heartbeat();digest.update(data)
                first=max(spec['offset']-position,0);last=min(end-position,len(data))
                if first<last:output.write(data[first:last]);copied+=last-first
                position+=len(data)
            if digest.hexdigest()!=expected or copied!=remaining:
                raise OSError('embedded video source fingerprint changed')
        else:
            source_file.seek(spec['offset'])
            while remaining is None or remaining>0:
                data=source_file.read(1024*1024 if remaining is None else min(1024*1024,remaining))
                if not data:
                    if remaining is not None:raise OSError('embedded video ended before its recorded length')
                    break
                heartbeat();output.write(data)
                if remaining is not None:remaining-=len(data)
        if _stat_key(os.fstat(source_file.fileno()),fd=source_file.fileno())!=spec['stat_key']:
            raise OSError('embedded video changed during extraction')

def pulse(cat,row):
    with cat.state() as c:
        if not c.execute("UPDATE analysis_jobs SET updated=? WHERE id=? AND lease=? AND cancel=0 AND state='running'",(int(time.time()),row['id'],row['lease'])).rowcount:raise LostLease()

def run_tool(cat,row,command,work):
    # Drain stderr into a private file while polling cancellation and heartbeats.
    # A reclaimed process is fenced by the lease before publishing any cache.
    with (work/'ffmpeg-private.log').open('wb') as errors:
        process=subprocess.Popen(command,stdout=subprocess.DEVNULL,stderr=errors,creationflags=0x08000000 if __import__('os').name=='nt' else 0)
        deadline=time.monotonic()+110
        try:
            while process.poll() is None:
                pulse(cat,row)
                if time.monotonic()>deadline:raise subprocess.TimeoutExpired(command,110)
                time.sleep(0.5)
            pulse(cat,row)
            return process.returncode
        finally:
            if process.poll() is None:process.kill();process.wait(timeout=5)

def retry(cat,share):
    sharing=Sharing(cat);status,_=sharing.status(share)
    if status!='active':raise PermissionError('仅可重试仍然有效的分享')
    schema(cat);count=0
    with cat.state() as c:
        c.execute('BEGIN IMMEDIATE')
        for job in c.execute("SELECT id,payload FROM analysis_jobs WHERE kind='sharing_media' AND state IN ('failed','cancelled')"):
            item=json.loads(job['payload'])[0]
            if item['share_id']!=share['id'] or item['revision']!=share['revision']:continue
            count+=c.execute("UPDATE analysis_jobs SET state='pending',cancel=0,started=NULL,finished=NULL,updated=?,errors='[]',last_error=NULL,lease=NULL WHERE id=?",(int(time.time()),job['id'])).rowcount
    cat.changed();return count

def enqueue(cat,row,p,kind,key):
    schema(cat);job_id='share-media-'+key
    with cat.state() as c:
        c.execute('BEGIN IMMEDIATE');existing=c.execute('SELECT * FROM analysis_jobs WHERE job_id=?',(job_id,)).fetchone()
        if existing:return dict(existing)
        now=int(time.time());payload=[dict(share_id=row['id'],slug=row['slug'],revision=row['revision'],file_id=p['id'],incarnation=p['incarnation'],kind=kind,key=key)]
        identifier=c.execute("INSERT INTO analysis_jobs(job_id,library,user_id,state,created,updated,payload,kind) VALUES(?,?,?,'pending',?,?,?,'sharing_media')",(job_id,row['library'],row['owner_id'],now,now,json.dumps(payload))).lastrowid
        return dict(c.execute('SELECT * FROM analysis_jobs WHERE id=?',(identifier,)).fetchone())

def step(cat):
    schema(cat);now=int(time.time())
    with cat.state() as c:
        c.execute('BEGIN IMMEDIATE');row=c.execute("SELECT * FROM analysis_jobs WHERE kind='sharing_media' AND cancel=0 AND (state='pending' OR (state='running' AND updated<?)) ORDER BY id LIMIT 1",(now-120,)).fetchone()
        if not row:return False
        row=dict(row);row['lease']=uuid.uuid4().hex
        c.execute("UPDATE analysis_jobs SET state='running',started=COALESCE(started,?),updated=?,lease=?,last_error='正在移除视频内嵌元数据并准备播放' WHERE id=?",(now,now,row['lease'],row['id']))
    error=None
    try:
        item=json.loads(row['payload'])[0];sharing=Sharing(cat);share,photos=sharing.public(item['slug'])
        if share['id']!=item['share_id'] or share['revision']!=item['revision']:raise ValueError('分享已变化，请刷新后重新生成预览')
        p=next((p for p in photos if p['id']==item['file_id'] and p['incarnation']==item['incarnation']),None)
        if not p:raise ValueError('照片已移除或不再分享')
        spec=source(cat,p,item['kind'])
        if preview_key(share,p,spec,item['kind'])!=item['key']:raise ValueError('原片已变化，请刷新后重新生成预览')
        target=preview_path(cat,item['key']);target.parent.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='prepare-',dir=target.parent) as folder:
            work=Path(folder);input_path=Path(spec['path'])
            if spec['offset']:
                input_path=work/'motion-input.mp4'
                copy_embedded(spec,input_path,lambda:pulse(cat,row))
            output=work/'preview.mp4'
            command=[cat.config['ffmpeg'],'-v','error','-nostdin','-i',str(input_path),'-map','0:v:0','-map','0:a?','-c:v','copy','-c:a','copy','-map_metadata','-1','-map_metadata:s','-1','-map_chapters','-1','-movflags','+faststart','-y',str(output)]
            result=run_tool(cat,row,command,work)
            if result:
                command[command.index('-c:a')+1]='aac'
                result=run_tool(cat,row,command,work)
            if result or not output.is_file() or output.stat().st_size==0:raise ValueError('该视频格式暂不支持共享预览；可在分享设置中选择是否允许下载原片')
            unchanged(spec);current,visible=sharing.public(item['slug'])
            if current['revision']!=item['revision'] or not any(q['id']==p['id'] and q['incarnation']==p['incarnation'] for q in visible):raise ValueError('分享或照片可见性已变化，未发布旧预览')
            pulse(cat,row)
            output.replace(target)
    except LostLease:return True
    except (OSError,ValueError,PermissionError,subprocess.SubprocessError):
        # FFmpeg stderr may contain original paths; it is never sent to a guest.
        error='共享视频未完成：原片、授权或格式已变化；请检查后刷新分享重试。'
    except Exception:
        error='共享视频任务暂未完成，请在电脑检查原片与服务后重试。'
    with cat.state() as c:
        c.execute("UPDATE analysis_jobs SET state=?,cursor=?,updated=?,finished=?,errors=?,last_error=? WHERE id=? AND lease=? AND cancel=0",('failed' if error else 'done',0 if error else 1,int(time.time()),int(time.time()),json.dumps([dict(message=error)] if error else []),error,row['id'],row['lease']))
    cat.changed();return True
