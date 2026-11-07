"""Durable offset recovery around the existing MIT chunked uploader/importer.

No second original store: the pinned ChunkedUpload owns staging and the pinned
completion view owns validation/import. Our host DB records exact file identity
and completion receipts. The existing OS lock serializes cross-process append,
offset inspection and completion, including legacy requests for managed IDs.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import time

from django.http import HttpResponse, JsonResponse
from fusion_file_coord import exclusive

CHUNK_BYTES = 2 * 1024 * 1024
PROTOCOL = 'photo-fusion-upload-v1'


def schema(cat):
    with cat.state() as c:
        c.execute('''CREATE TABLE IF NOT EXISTS upload_resumes(
          fingerprint TEXT PRIMARY KEY,upload_id TEXT NOT NULL UNIQUE,user_id INTEGER NOT NULL,
          library TEXT NOT NULL,scope TEXT NOT NULL,md5 TEXT NOT NULL,size INTEGER NOT NULL,
          state TEXT NOT NULL DEFAULT 'uploading',filename TEXT,response TEXT,updated INTEGER NOT NULL)''')


def scope(cat, grant):
    library = next(v for v in cat.config['libraries'] if v['id'] == grant['upload_library'])
    value = [library['id'], str(Path(library['database']).resolve()),
             str(Path(library['uploadPath']).resolve()), str(Path(library['uploadView']).resolve())]
    return hashlib.sha256(json.dumps(value).encode()).hexdigest()


def find(cat, upload_id):
    with cat.state() as c:
        if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='upload_resumes'").fetchone():
            return None
        row = c.execute('SELECT * FROM upload_resumes WHERE upload_id=?', (upload_id,)).fetchone()
        return dict(row) if row else None


def permitted(row, cat, grant, user):
    if row['user_id'] != user.id or row['library'] != grant['upload_library'] or row['scope'] != scope(cat, grant):
        raise PermissionError('上传会话不属于当前账号和目标图库')


def staged(row):
    from chunked_upload.models import ChunkedUpload
    return ChunkedUpload.objects.filter(upload_id=row['upload_id'], user_id=row['user_id']).first()


def reconcile(stage):
    """Remove only unacknowledged crash tail, never trust bytes past DB offset."""
    path = Path(stage.file.path)
    if not path.is_file() or path.stat().st_size < stage.offset:
        raise ValueError('上传暂存数据不完整，请重新开始')
    if path.stat().st_size > stage.offset:
        with path.open('r+b') as stream:
            stream.truncate(stage.offset)
            stream.flush()
            os.fsync(stream.fileno())


def wire(row, stage=None):
    return dict(protocol=PROTOCOL, upload_id=row['upload_id'], md5=row['md5'], size=row['size'],
                offset=row['size'] if row['state'] == 'done' or stage is None else int(stage.offset),
                state='done' if row['state'] == 'done' else 'uploading', chunk_bytes=CHUNK_BYTES)


def handle(request, cat, grant, user, path):
    from constance import config
    if not config.ALLOW_UPLOAD:
        raise PermissionError('电脑已关闭上传')
    match = re.fullmatch(r'/api/fusion-upload-resume(?:/([a-f0-9]{32}))?', path)
    if not match:
        raise ValueError('上传会话地址无效')
    schema(cat)
    with exclusive(cat.host_db, wait_seconds=2):
        if match[1] and request.method == 'GET':
            row = find(cat, match[1])
            if not row:
                return JsonResponse({'detail': '上传会话已失效'}, status=410)
            permitted(row, cat, grant, user)
            if row['state'] == 'done':
                return JsonResponse(wire(row))
            stage = staged(row)
            if stage is None and row['state'] == 'completing':
                if copied_original(row, user, cat, grant):
                    return JsonResponse(wire(row))
                return completion_unavailable()
            if stage is None or stage.expired:
                return JsonResponse({'detail': '上传会话已失效，请重试'}, status=410)
            reconcile(stage)
            return JsonResponse(wire(row, stage))
        if match[1] or request.method != 'POST':
            raise ValueError('上传会话操作无效')
        data = json.loads(request.body or b'{}')
        md5, size = data.get('md5'), data.get('size')
        if not isinstance(md5, str) or not re.fullmatch('[a-f0-9]{32}', md5) or type(size) != int or not 0 < size <= 9007199254740991:
            raise ValueError('原片校验值或大小无效')
        target = scope(cat, grant)
        identity = hashlib.sha256(json.dumps([user.id, target, md5, size]).encode()).hexdigest()
        with cat.state() as c:
            found = c.execute('SELECT * FROM upload_resumes WHERE fingerprint=?', (identity,)).fetchone()
        row = dict(found) if found else None
        if row:
            permitted(row, cat, grant, user)
            if row['state'] == 'done':
                return JsonResponse(wire(row))
            stage = staged(row)
            if stage is None and row['state'] == 'completing':
                if copied_original(row, user, cat, grant):
                    return JsonResponse(wire(row))
                return completion_unavailable()
            if stage is not None and not stage.expired:
                try:
                    reconcile(stage)
                    if row['state'] == 'completing' and stage.offset == size and stage.md5 != md5:
                        raise ValueError('暂存原片校验失败')
                    return JsonResponse(wire(row, stage))
                except ValueError:
                    # Only this account's damaged temporary upload is replaced.
                    stage.delete(delete_file=True)
            elif stage is not None:
                stage.delete(delete_file=True)
            with cat.state() as c:
                c.execute('DELETE FROM upload_resumes WHERE fingerprint=?', (identity,))
        from api.views.upload import UploadPhotosChunked
        stage = UploadPhotosChunked().create_chunked_upload(save=True, user=user, filename='resume')
        with cat.state() as c:
            c.execute('''INSERT INTO upload_resumes(fingerprint,upload_id,user_id,library,scope,md5,size,updated)
                         VALUES(?,?,?,?,?,?,?,?)''',
                      (identity, stage.upload_id, user.id, grant['upload_library'], target, md5, size, int(time.time())))
        return JsonResponse(wire(find(cat, stage.upload_id), stage))


def completion_unavailable():
    # A completion may have committed before a later desktop file operation.
    # Never silently start a new import that would resurrect a deleted file.
    return JsonResponse({'code': 'fusion_upload_completion_unavailable',
                         'detail': '上传完成阶段的文件位置发生变化，请在电脑检查该任务后重试'}, status=409)


def copied_original(row, user, cat, grant):
    """Recover a process death after the pinned importer copied/deleted staging."""
    if not row['filename']:
        return False
    from django.utils.text import get_valid_filename
    name = get_valid_filename(row['filename'])
    root = (Path(user.upload_root()) / 'web').resolve()
    stem, suffix = os.path.splitext(name)
    candidates = [file for file in [root / name, root / (stem + '_' + row['md5'] + str(user.id) + suffix)]
                  if file.resolve().is_relative_to(root)]
    # Existing native file identity can survive an authorized desktop move.
    candidates.extend(Path(p['path']) for p in cat.photos(grant, True)
                      if p['library'] == row['library'] and p['image_hash'] == row['md5'] + str(user.id))
    for file in candidates:
        if not file.is_file() or file.stat().st_size != row['size']:
            continue
        with file.open('rb') as stream:
            digest = hashlib.md5()
            for block in iter(lambda: stream.read(1024 * 1024), b''):
                digest.update(block)
            if digest.hexdigest() == row['md5']:
                return True
    return False


def legacy(request, cat, grant, user, path, callback):
    """Protect managed IDs even if the caller omits the optional protocol header."""
    upload_id = request.POST.get('upload_id')
    row = find(cat, upload_id) if upload_id else None
    if row is None:
        return callback()
    with exclusive(cat.host_db, wait_seconds=2):
        row = find(cat, upload_id)
        permitted(row, cat, grant, user)
        completing = path.endswith('/complete')
        if completing and str(request.POST.get('md5', '')).lower() != row['md5']:
            raise ValueError('上传校验值与原片会话不一致')
        if row['state'] == 'done':
            if completing:
                return HttpResponse(row['response'] or '{}', content_type='application/json')
            return JsonResponse({'detail': '上传已完成', 'offset': row['size']}, status=409)
        stage = staged(row)
        if stage is None:
            if completing and row['state'] == 'completing' and not copied_original(row, user, cat, grant):
                return completion_unavailable()
            if not completing or row['state'] != 'completing':
                return JsonResponse({'detail': '上传会话已失效，请重试'}, status=410)
            request._fusion_resume_recovered = True
        else:
            if stage.expired:
                return JsonResponse({'detail': '上传会话已过期，请重试'}, status=410)
            reconcile(stage)
            if completing:
                if stage.offset != row['size']:
                    raise ValueError('原片尚未完整上传')
                # The pinned view verifies the full checksum and performs import.
                if row['state'] == 'completing' and stage.status == 2:
                    stage.status = 1
                    stage.completed_on = None
                    stage.save(update_fields=['status', 'completed_on'])
            else:
                match = re.fullmatch(r'bytes (\d+)-(\d+)/(\d+)', request.META.get('HTTP_CONTENT_RANGE', ''))
                if not match:
                    raise ValueError('分块范围无效')
                start, end, total = map(int, match.groups())
                chunk = request.FILES.get('file')
                if total != row['size'] or start != stage.offset or end < start or end >= total or end-start+1 > CHUNK_BYTES or chunk is None or chunk.size != end-start+1:
                    return JsonResponse({'detail': '分块偏移或大小不一致', 'offset': stage.offset}, status=409)
        if completing:
            with cat.state() as c:
                c.execute("UPDATE upload_resumes SET state='completing',filename=COALESCE(filename,?),updated=? WHERE upload_id=?",
                          (request.POST.get('filename'), int(time.time()), upload_id))
            def save_receipt(response):
                if not 200 <= response.status_code < 300:
                    return
                if hasattr(response, 'render'):
                    response.render()
                with cat.state() as c:
                    c.execute("UPDATE upload_resumes SET state='done',response=?,updated=? WHERE upload_id=?",
                              (response.content.decode('utf-8'), int(time.time()), upload_id))
                request._fusion_resume_receipt_saved = True
            # The host importer calls this while still holding its per-library
            # file-operation lock, before a later desktop delete/move can run.
            request._fusion_resume_finish = save_receipt
        response = callback()
        if 200 <= response.status_code < 300:
            if completing:
                if not getattr(request, '_fusion_resume_receipt_saved', False):
                    save_receipt(response)
            else:
                stage = staged(row)
                # Force staged bytes to durable storage before acknowledging them.
                with open(stage.file.path, 'r+b') as stream:
                    stream.flush()
                    os.fsync(stream.fileno())
        return response
