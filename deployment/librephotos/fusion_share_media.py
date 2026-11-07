"""Share-only metadata-free previews and guarded original/Range responses."""
import hashlib
import io
import json
import mimetypes
import os
from pathlib import Path
import re
from urllib.parse import quote
from fusion_file_io import _regular,_stat_key
from fusion_file_plan import FileOperationError

def unavailable(message='共享媒体暂不可读取，请刷新或等待电脑恢复'):
    raise FileOperationError('fusion_share_media_unavailable',message,503)

def motion_digest(p):
    """A version-2 embedded range is usable only with its original digest."""
    if p.get('motion_photo_detector_version')!=2:return None
    digest=p.get('motion_photo_source_sha256')
    if not isinstance(digest,str) or not re.fullmatch('[a-f0-9]{64}',digest) or p.get('motion_photo_length') is None:
        unavailable('实况照片信息不完整，请先在电脑刷新图库')
    return digest

def verify_source_digest(handle,path,expected):
    """Verify an already-open original and its current path before serving."""
    if expected is None:return
    if not isinstance(expected,str) or not re.fullmatch('[a-f0-9]{64}',expected):unavailable('实况照片版本无效，请刷新图库')
    try:
        before=_stat_key(os.fstat(handle.fileno()),fd=handle.fileno())
        handle.seek(0);digest=hashlib.sha256()
        while chunk:=handle.read(1024*1024):digest.update(chunk)
        after=_stat_key(os.fstat(handle.fileno()),fd=handle.fileno())
        resolved=Path(path).resolve(strict=True)
        current=_stat_key(resolved.stat(),path=resolved)
        if before!=after or before!=current or digest.hexdigest()!=expected:
            unavailable('原片已变化，请先在电脑刷新图库')
    except OSError:unavailable('原片暂不可读取，请先在电脑刷新图库')

def source(cat,p,kind):
    value=dict(path=p['path'],root=p['root_path'],file_id=p['id'],incarnation=p['incarnation'],size=p['size'],mtime=p['modified_at'],offset=0)
    if kind=='motion':
        if p['file_type']==2:raise PermissionError('此照片没有实况视频')
        if p['live_photo_video_id']:
            with cat.db(p['library']) as c:
                row=c.execute('''SELECT a.id,a.name,a.size,a.modified_at,f.path,r.path AS root,r.excluded_folders,i.token
                  FROM afiles a JOIN afolders f ON f.id=a.folder_id JOIN albums r ON r.id=f.album_id
                  JOIN fusion_file_incarnations i ON i.file_id=a.id
                  WHERE a.id=? AND a.file_type=2 AND NOT EXISTS(SELECT 1 FROM fusion_photo_state s WHERE s.file_id=a.id AND (s.hidden=1 OR s.trashed=1))
                  AND NOT EXISTS(SELECT 1 FROM afolders x WHERE x.album_id=f.album_id AND x.is_excluded_from_search=1 AND (x.path=f.path OR instr(f.path,x.path || ?)=1))''',(p['live_photo_video_id'],os.sep)).fetchone()
            if not row:raise PermissionError('实况视频已隐藏、移除或不再授权')
            relative=Path(row['path']).relative_to(Path(row['root']))
            if relative.parts and relative.parts[0] in json.loads(row['excluded_folders'] or '[]'):raise PermissionError('实况视频目录已排除')
            value.update(path=str(Path(row['path'])/row['name']),root=row['root'],file_id=row['id'],incarnation=row['token'],size=row['size'],mtime=row['modified_at'])
        elif p['motion_photo_offset']:
            value['offset']=int(p['motion_photo_offset'])
            if not 0<value['offset']<value['size']:raise PermissionError('实况视频范围无效')
            length=p.get('motion_photo_length')
            if length is not None:
                if type(length) is not int or length<=0 or length>value['size']-value['offset']:raise PermissionError('实况视频范围无效')
                value['length']=length
            digest=motion_digest(p)
            if digest is not None:value['source_sha256']=digest
        else:raise PermissionError('此照片没有实况视频')
    elif kind=='video' and p['file_type']!=2:raise PermissionError('此照片不是视频')
    path=Path(value['path'])
    try:
        if not path.resolve().is_relative_to(Path(value['root']).resolve()):raise PermissionError('媒体不在授权原片目录')
        stat=path.stat(follow_symlinks=False)
        if not _regular(stat) or stat.st_size!=value['size'] or int(stat.st_mtime)!=value['mtime']:unavailable('原片已变化或暂时离线，请先在电脑刷新图库')
        value['stat_key']=_stat_key(stat,path=path)
    except OSError:unavailable()
    return value

def unchanged(spec):
    try:
        if _stat_key(Path(spec['path']).stat(follow_symlinks=False),path=spec['path'])!=spec['stat_key']:unavailable('原片在准备共享媒体时发生变化，请刷新')
    except OSError:unavailable()

def preview_key(row,p,spec,kind):
    value=[row['id'],row['revision'],p['incarnation'],p['version'],kind,{k:v for k,v in spec.items() if k not in ('path','root')}]
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()

def preview_path(cat,key):
    if not re.fullmatch('[a-f0-9]{64}',key):raise ValueError('预览缓存编号无效')
    return Path(cat.config['cachePath'])/'sharing-media'/key[:2]/(key+'.mp4')

def ensure_video(sharing,row,p,kind):
    from fusion_share_media_jobs import enqueue
    spec=source(sharing.cat,p,kind);key=preview_key(row,p,spec,kind);target=preview_path(sharing.cat,key)
    if target.is_file():return dict(state='ready',message=''),target
    job=enqueue(sharing.cat,row,p,kind,key)
    state='failed' if job['state']=='failed' else 'cancelled' if job['state']=='cancelled' else 'pending'
    return dict(state=state,message='视频格式暂不支持此共享预览，请在电脑任务中查看' if state=='failed' else '视频预览已取消，可在电脑重新生成' if state=='cancelled' else '电脑正在准备共享视频预览'),target

class _OwnedStream:
    """Close the opened file even when a response is abandoned before iteration."""
    def __init__(self,iterator,handle):
        self.iterator=iterator
        self.handle=handle

    def __iter__(self):return iter(self.iterator)

    def close(self):
        try:self.iterator.close()
        finally:self.handle.close()


def stream(request,path,offset=0,mime='application/octet-stream',filename=None,spec=None,allow_empty=False,length=None,expected_sha256=None):
    from django.http import JsonResponse,StreamingHttpResponse
    try:handle=open(path,'rb')
    except OSError:unavailable()
    if spec and _stat_key(os.fstat(handle.fileno()),fd=handle.fileno())!=spec['stat_key']:
        handle.close();unavailable()
    try:
        verify_source_digest(handle,path,expected_sha256)
        guard_stat=_stat_key(os.fstat(handle.fileno()),fd=handle.fileno()) if expected_sha256 is not None else None
    except Exception:
        handle.close();raise
    full_size=os.fstat(handle.fileno()).st_size
    if not isinstance(offset,int) or offset<0 or offset>full_size:
        handle.close();unavailable()
    if length is not None and (type(length) is not int or length<=0 or length>full_size-offset):
        handle.close();unavailable()
    size=full_size-offset if length is None else length
    # Original-media requests historically return an empty file as 200. Share
    # downloads and an empty embedded video keep their stricter behavior.
    if size==0 and (not allow_empty or offset!=0):handle.close();unavailable()
    start=0;end=size-1;status=200;raw=request.META.get('HTTP_RANGE')
    if raw:
        match=re.fullmatch(r'bytes=(\d*)-(\d*)',raw,flags=re.IGNORECASE)
        if not match or not any(match.groups()):handle.close();raise ValueError('媒体范围无效')
        try:
            if not match[1]:
                suffix=int(match[2]);start=max(0,size-suffix)
                if suffix<=0:start=size
            else:
                start=int(match[1]);end=min(size-1,int(match[2])) if match[2] else size-1
        except ValueError:
            # Python limits conversion of exceptionally long integer strings.
            # Close the file before reporting a malformed range.
            handle.close();raise ValueError('媒体范围无效') from None
        if start>=size or start>end:
            handle.close();response=JsonResponse({'detail':'媒体范围无效'},status=416);response['Content-Range']=f'bytes */{size}';return response
        status=206
    def chunks():
        try:
            handle.seek(offset+start);remaining=end-start+1
            while remaining:
                if (spec or guard_stat) and _stat_key(os.fstat(handle.fileno()),fd=handle.fileno())!=(spec['stat_key'] if spec else guard_stat):break
                data=handle.read(min(1024*1024,remaining))
                if not data:break
                remaining-=len(data);yield data
        finally:handle.close()
    response=StreamingHttpResponse(_OwnedStream(chunks(),handle),status=status,content_type=mime)
    response['Content-Length']=end-start+1;response['Accept-Ranges']='bytes'
    if status==206:response['Content-Range']=f'bytes {start}-{end}/{size}'
    if filename:response['Content-Disposition']="attachment; filename*=UTF-8''"+quote(filename,safe='')
    return response

def media(request,sharing,row,p,kind):
    from django.http import HttpResponse,JsonResponse
    if kind in ('thumbnail','preview'):
        from PIL import Image,ImageOps
        spec=source(sharing.cat,p,'image')
        try:
            with Image.open(io.BytesIO(sharing.cat.thumbnail(p))) as opened:
                image=ImageOps.exif_transpose(opened).convert('RGB');image.thumbnail((640,640) if kind=='thumbnail' else (1600,1600));output=io.BytesIO();image.save(output,format='JPEG',quality=88)
        except (OSError,ValueError):unavailable('此照片的共享预览暂未生成，请在电脑检查格式支持')
        unchanged(spec)
        return HttpResponse(output.getvalue(),content_type='image/jpeg')
    if kind in ('download','motion-download'):
        if not row['can_download']:raise PermissionError('此分享未允许下载原片')
        spec=source(sharing.cat,p,'motion' if kind=='motion-download' else 'image')
        return stream(request,spec['path'],spec['offset'],'video/mp4' if kind=='motion-download' else mimetypes.guess_type(spec['path'])[0] or 'application/octet-stream',Path(spec['path']).stem+'.mp4' if spec['offset'] else Path(spec['path']).name,spec,length=spec.get('length'),expected_sha256=spec.get('source_sha256'))
    chosen=request.GET.get('kind','video' if p['file_type']==2 else 'motion') if kind=='status' else kind
    if chosen not in ('video','motion'):raise ValueError('共享媒体类型无效')
    status,target=ensure_video(sharing,row,p,chosen)
    if kind=='status':return JsonResponse(status)
    if status['state']!='ready':
        response=JsonResponse(dict(code='sharing_media_pending' if status['state']=='pending' else 'sharing_media_failed',detail=status['message']),status=503);response['Retry-After']='2';return response
    return stream(request,target,mime='video/mp4')
