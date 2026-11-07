"""Durable shared-index jobs. Inference stays in the running native desktop."""
import json
import os
from pathlib import Path
import struct
import threading
import time
import uuid
from fusion_native import NativeUnavailable, image_embedding
from fusion_media import VIDEO

_lock=threading.Lock()
_thread=None


def schema(cat):
    with cat.state() as c:
        c.executescript('''BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS analysis_jobs(id INTEGER PRIMARY KEY AUTOINCREMENT,job_id TEXT UNIQUE NOT NULL,library TEXT NOT NULL,user_id INTEGER NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL,started INTEGER,updated INTEGER NOT NULL,finished INTEGER,cursor INTEGER NOT NULL DEFAULT 0,payload TEXT NOT NULL,errors TEXT NOT NULL DEFAULT '[]',cancel INTEGER NOT NULL DEFAULT 0,last_error TEXT);
        CREATE TABLE IF NOT EXISTS analysis_seen(library TEXT,file_id INTEGER,size INTEGER,mtime INTEGER,error TEXT,PRIMARY KEY(library,file_id));
        ''')
        if 'kind' not in {row[1] for row in c.execute('PRAGMA table_info(analysis_jobs)')}:c.execute("ALTER TABLE analysis_jobs ADD COLUMN kind TEXT NOT NULL DEFAULT 'semantic'")
        if 'lease' not in {row[1] for row in c.execute('PRAGMA table_info(analysis_jobs)')}:c.execute('ALTER TABLE analysis_jobs ADD COLUMN lease TEXT')
        if 'payload_count' not in {row[1] for row in c.execute('PRAGMA table_info(analysis_jobs)')}:c.execute('ALTER TABLE analysis_jobs ADD COLUMN payload_count INTEGER')
        if 'legacy_error_count' not in {row[1] for row in c.execute('PRAGMA table_info(analysis_jobs)')}:c.execute('ALTER TABLE analysis_jobs ADD COLUMN legacy_error_count INTEGER')
        c.commit()
        c.executescript('BEGIN IMMEDIATE;\n'+Path(__file__).with_name('fusion_analysis_plan.sql').read_text(encoding='utf-8'))
    from fusion_semantic import schema as semantic_schema
    semantic_schema(cat)


def enqueue(cat,library,user_id,files=None,automatic=False,subscription=False):
    schema(cat)
    from fusion_semantic import enqueue as shared_enqueue
    return shared_enqueue(cat,library,user_id,files,automatic,subscription)


def wire(row,user):
    from fusion_catalog import iso
    state=row['state']
    try:
        errors=json.loads(row['errors'])
        if not isinstance(errors,list):raise ValueError('invalid legacy errors')
    except (ValueError,TypeError):errors=[dict(message='旧任务错误记录损坏；原始记录已保留，请重新提交分析任务')]
    total=row['plan_count'] if row.get('plan_count') is not None else len(json.loads(row['payload']))
    planning=row.get('kind')=='semantic' and not row.get('plan_ready',True) and state in ('pending','running')
    if row.get('kind')=='scenes':
        return dict(id=row['id'],job_id=row['job_id'],queued_at=iso(row['created']),started_at=iso(row['started']),finished_at=iso(row['finished']),finished=state in ('done','failed','cancelled'),failed=state=='failed',cancelled=state=='cancelled',job_type=904,job_type_str='Photo Fusion 共享场景分类',started_by=dict(id=row['user_id'],username='本机主图库',first_name='',last_name=''),progress_current=row['cursor'],progress_target=8,progress_step=row.get('last_error') or '使用已有原图库向量更新家庭、美食、风景等场景；不修改手工标签',result=dict(error_count=len(errors),errors=errors,engine='photo-fusion-native'))
    faces=row.get('kind')=='faces';media=row.get('kind')=='sharing_media';metadata=row.get('kind')=='media_metadata'
    return dict(id=row['id'],job_id=row['job_id'],queued_at=iso(row['created']),started_at=iso(row['started']),finished_at=iso(row['finished']),finished=state in ('done','failed','cancelled'),failed=state=='failed',cancelled=state=='cancelled',job_type=903 if metadata else 902 if media else 901 if faces else 900,job_type_str='Photo Fusion 上传媒体信息与实况配对' if metadata else 'Photo Fusion 分享视频预览' if media else 'Photo Fusion 共享人物识别' if faces else 'Photo Fusion 共享 AI 索引',started_by=dict(id=row['user_id'],username='本机主图库',first_name='',last_name=''),progress_current=row['cursor'],progress_target=total+int(faces),progress_step=row.get('last_error') or ('正在分批准备原图库照片，已登记 '+str(total)+' 项；可取消或在重启后继续' if planning else '部分照片失败，请重试' if state=='failed' else '读取原片信息并配对实况；取消会停止后续文件' if metadata else '移除视频内嵌元数据并准备分享播放' if media else '分析人脸并更新既有的人物分组' if faces else '读取原图库照片并使用桌面模型分析'),result=dict(error_count=len(errors),errors=errors,engine='photo-fusion-ffmpeg' if media else 'photo-fusion-native'))


def rows(cat,libraries):
    schema(cat)
    from fusion_analysis_plan import rows as headers
    with cat.state() as c:return headers(c,libraries)


def cancel(cat,identifier,libraries,include_errors=True):
    schema(cat)
    with cat.state() as c:
        c.execute('BEGIN IMMEDIATE')
        from fusion_analysis_plan import head
        row=head(c,identifier,include_errors=include_errors)
        if not row or row['library'] not in libraries:raise PermissionError('任务不存在或未授权')
        c.execute("UPDATE analysis_jobs SET cancel=1,state='cancelled',finished=?,updated=? WHERE id=? AND state IN ('pending','running')",(int(time.time()),int(time.time()),identifier))
        result=head(c,identifier,public=include_errors,include_errors=include_errors)
        if result['state']=='cancelled' and row['kind'] in ('faces','semantic','scenes'):
            key={'faces':'native_faces_enabled','semantic':'native_analysis_enabled','scenes':'native_scenes_enabled'}[row['kind']]
            enabled=c.execute('SELECT value FROM settings WHERE key=?',(key,)).fetchone()
            value=json.loads(enabled[0]) if enabled else {};value[row['library']]=False
            c.execute('INSERT OR REPLACE INTO settings VALUES (?,?)',(key,json.dumps(value)))
    if result['state']=='cancelled' and result['kind']=='faces':
        from fusion_native import call
        try:call(cat.config,'face_cluster_cancel',dict(library=result['library'],job_id=result['job_id']))
        except NativeUnavailable:pass
    return result


def _automatic(cat,user_id):
    schema(cat)
    from fusion_semantic import automatic
    return automatic(cat,user_id)


def _step(cat):
    schema(cat)
    from fusion_semantic import step
    return step(cat)


def start(config):
    global _thread
    with _lock:
        if _thread and _thread.is_alive():return
        def run():
            from fusion_catalog import Catalog
            from fusion_host import owner_user
            while True:
                try:
                    cfg=json.loads(Path(os.environ['PHOTO_FUSION_HOST_CONFIG']).read_text(encoding='utf-8'));cat=Catalog(cfg)
                    import fusion_face_jobs, fusion_share_media_jobs, fusion_media_jobs, fusion_scenes
                    busy=False;face_busy=False
                    media_busy=fusion_share_media_jobs.step(cat)
                    # Face models and semantic models are independent. A CLIP
                    # download/connection failure must not starve face work.
                    if cfg.get('nativeBridge'):
                        try:media_busy=fusion_media_jobs.step(cat) or media_busy
                        except NativeUnavailable:pass
                        try:
                            fusion_scenes.automatic(cat,owner_user().id)
                            busy=fusion_scenes.step(cat) or busy
                        except NativeUnavailable:pass
                        try:
                            _automatic(cat,owner_user().id)
                            busy=_step(cat) or busy
                        except NativeUnavailable:pass
                        try:
                            fusion_face_jobs.automatic(cat,owner_user().id)
                            face_busy=fusion_face_jobs.step(cat)
                        except NativeUnavailable:pass
                    time.sleep(0.5 if face_busy else 0.05 if busy or media_busy else 2)
                except Exception:
                    # Durable pending/running rows are retried after connection
                    # recovery. HTTP status exposes the engine's real failure.
                    time.sleep(5)
        _thread=threading.Thread(target=run,name='PhotoFusionSharedIndex',daemon=True);_thread.start()
