"""Plan file groups against the existing Photo Fusion catalog, without moving.

The grouped suffix / collision rules adapt MIT LibrePhotos api/photos/files.py
at 3735817d309579eb17cd2051f8c353197f62857c (Copyright 2017 Hooram Nam).
Native IDs, authorization and resource pairing remain Photo Fusion-owned.
"""
import json
import os
from pathlib import Path
import re

MAX_RENAME_ATTEMPTS = 999


class FileOperationError(Exception):
    def __init__(self, code, message, status=400, context=None):
        super().__init__(message)
        self.code, self.status, self.context = code, status, context


def token(cat, library, folder_id):
    return 'pf-folder:' + str(cat.wire_id('folder', library, folder_id))


def _within(path, root):
    path, root = Path(path), Path(root)
    return path.is_relative_to(root) and path.resolve().is_relative_to(root.resolve())


def _visible(folder):
    if folder.get('recycled'):return False
    root, path = Path(folder['root_path']), Path(folder['path'])
    if not path.is_dir() or not _within(path, root):
        return False
    parts = path.relative_to(root).parts
    excluded = json.loads(folder.get('excluded_folders') or '[]')
    return not any(p.startswith('.') or p in excluded for p in parts)


def folder(cat, grant, value):
    match = re.fullmatch(r'pf-folder:(\d+)', str(value))
    if not match:
        raise FileOperationError('invalid_folder', '请选择图库中的文件夹')
    library, identifier = cat.local_id('folder', int(match[1]), grant)
    with cat.db(library) as c:
        row = c.execute('''SELECT f.*,EXISTS(SELECT 1 FROM fusion_folder_recycle_scopes s JOIN fusion_folder_recycle_roots r ON r.group_id=s.group_id WHERE s.folder_id=f.id AND r.active=1) AS recycled,a.path AS root_path,a.name AS root_name,
            a.file_types,a.excluded_folders,a.small_image_filter
            FROM afolders f JOIN albums a ON a.id=f.album_id WHERE f.id=?''', (identifier,)).fetchone()
    if not row or not _visible(dict(row)):
        raise FileOperationError('unavailable_folder', '文件夹已变化、已排除或不在授权范围', 403)
    return library, dict(row)


def position(cat, photo):
    with cat.db(photo['library']) as c:
        incarnation=c.execute('SELECT token FROM fusion_file_incarnations WHERE file_id=?',(photo['id'],)).fetchone()
    if not incarnation:raise FileOperationError('missing_identity','照片身份已变化，请刷新后重试',409)
    try:
        from fusion_file_io import stat_key
        value=stat_key(photo['path'])
    except OSError as error:
        raise FileOperationError('not_on_disk','原片不在原位置，请先刷新电脑图库',409) from error
    # Strings preserve 64-bit inode/device/time values across JavaScript JSON.
    signature={key:str(value[key]) for key in ('device','inode','size','mtime_ns')}
    if os.name=='nt':
        # Keep the existing v1 phone position representation. The private IO
        # journal separately records full OS volume and 128-bit file IDs.
        signature['device']=str(value['device']&0xffffffff)
        signature['inode']=str(value['inode']&0xffffffffffffffff)
    return dict(name=photo['name'],folder=token(cat,photo['library'],photo['folder_id']),
                trashed=bool(photo['trashed']),incarnation=incarnation[0],stat=signature)


def same_position(base,current):
    from fusion_file_io import stat_signature_matches
    return (isinstance(base,dict) and all(base.get(k)==current[k] for k in ('name','folder','trashed','incarnation'))
            and stat_signature_matches(current['stat'],base.get('stat')))


def folders(cat, grant, image_hash, value=None):
    photo = cat.photo(image_hash, grant)
    library = photo['library']
    current = folder(cat, grant, value) if value else None
    if current and current[0] != library:
        raise FileOperationError('different_library', '请在照片所属的图库中选择目标文件夹', 403)
    with cat.db(library) as c:
        rows = [dict(r) for r in c.execute('''SELECT f.*,EXISTS(SELECT 1 FROM fusion_folder_recycle_scopes s JOIN fusion_folder_recycle_roots r ON r.group_id=s.group_id WHERE s.folder_id=f.id AND r.active=1) AS recycled,a.path AS root_path,a.name AS root_name,
            a.file_types,a.excluded_folders,a.small_image_filter
            FROM afolders f JOIN albums a ON a.id=f.album_id''')]
    selected=[]
    for row in rows:
        path=Path(row['path'])
        is_child=(path.parent==Path(current[1]['path'])) if current else (path==Path(row['root_path']))
        if not is_child or not _visible(row):continue
        selected.append(dict(name=path.name if current else row['root_name'],path=token(cat,library,row['id']),
                             has_subfolders=any(Path(r['path']).parent==path and _visible(r) for r in rows)))
    selected.sort(key=lambda item:item['name'].casefold())
    return dict(path=value,folders=selected[:1000],truncated=len(selected)>1000)


def valid_name(name):
    if not isinstance(name,str) or not name or name.startswith('.') or name.endswith((' ','.')):
        raise FileOperationError('invalid_name','文件名不能为空，且不能以点开头或以空格、点结尾')
    if re.search(r'[<>:"/\\|?*\x00-\x1f]',name) or len(name.encode('utf-16-le'))//2>255:
        raise FileOperationError('invalid_name','文件名包含无效字符或长度超过限制')
    if name.split('.')[0].upper() in {'CON','PRN','AUX','NUL',*(f'COM{i}' for i in range(1,10)),*(f'LPT{i}' for i in range(1,10))}:
        raise FileOperationError('invalid_name','此文件名是系统保留名称')
    return name


def _resources(cat, photo):
    library=photo['library']
    with cat.db(library) as c:
        all_rows=[dict(r) for r in c.execute('SELECT a.id,a.name,a.folder_id,a.file_type,a.width,a.height,a.live_photo_video_id,f.path,f.album_id,al.path AS root_path FROM afiles a JOIN afolders f ON f.id=a.folder_id JOIN albums al ON al.id=f.album_id')]
    by_id={r['id']:r for r in all_rows}
    members=[by_id[photo['id']]]
    while paired:=members[-1].get('live_photo_video_id'):
        if paired not in by_id:raise FileOperationError('missing_component','配套照片或视频记录已缺失')
        if paired in {r['id'] for r in members}:raise FileOperationError('shared_file','配套资源关系形成循环，未拆分资源')
        if any(r['live_photo_video_id']==paired and r['id']!=members[-1]['id'] for r in all_rows):
            raise FileOperationError('shared_file','配套资源还被其他照片使用，未移动共享文件')
        members.append(by_id[paired])
    found={};member_ids={r['id'] for r in members}
    for row in members:
        path=Path(row['path'])/row['name'];stem=path.stem
        if not path.is_file() or not _within(path, row['root_path']):
            raise FileOperationError('not_on_disk','照片或配套文件不在原位置，请先刷新电脑图库')
        found[os.path.normcase(str(path))]=dict(source=str(path),id=row['id'],folder_id=row['folder_id'],album_id=row['album_id'],name=row['name'],suffix=path.suffix,file_type=row['file_type'],width=row['width'],height=row['height'])
        names={p.name.casefold():p for p in path.parent.iterdir() if p.is_file()}
        for tail in ('.xmp',path.suffix+'.xmp','.aae',path.suffix+'.aae'):
            sidecar=names.get((stem+tail).casefold())
            if not sidecar:continue
            if any(r['id'] not in member_ids and r['file_type'] in (1,2,3) and Path(r['path'])==path.parent and Path(r['name']).stem.casefold()==stem.casefold() for r in all_rows):
                raise FileOperationError('shared_file','同名侧车还被其他照片使用，未拆分共享元数据')
            key=os.path.normcase(str(sidecar));existing=next((r for r in all_rows if Path(r['path'])==sidecar.parent and r['name'].casefold()==sidecar.name.casefold()),None)
            found.setdefault(key,dict(source=str(sidecar),id=existing['id'] if existing else None,folder_id=row['folder_id'],album_id=row['album_id'],name=sidecar.name,suffix=sidecar.name[len(stem):]))
    return list(found.values())


def plan(cat, grant, request):
    photo=cat.photo(request['photo_id'],grant)
    operation=request.get('operation');base=request.get('base')
    if operation not in ('rename','move','delete'):
        raise FileOperationError('invalid_operation','不支持的文件操作')
    current=position(cat,photo)
    if not same_position(base,current):
        raise FileOperationError('fusion_file_conflict','电脑上的照片位置或回收状态已变化',409,dict(base=base,current=current))
    if operation=='delete' and not photo['trashed']:
        raise FileOperationError('not_trashed','请先将照片移到回收站，再执行永久删除',409)
    if operation!='delete' and photo['trashed']:
        raise FileOperationError('trashed','请先还原回收站中的照片',409)
    resources=_resources(cat,photo);name=photo['name'];target_folder_id=photo['folder_id'];target_album_id=photo['album_id'];target=Path(photo['folder_path'])
    if operation=='rename':
        name=valid_name(request.get('name'))
        if Path(name).suffix.casefold()!=Path(photo['name']).suffix.casefold():
            raise FileOperationError('extension_changed','重命名保留原扩展名，不会转换照片格式')
    elif operation=='move':
        if request.get('on_conflict') not in ('rename','skip'):
            raise FileOperationError('invalid_conflict_policy','请选择同名时改名或跳过')
        library,dest=folder(cat,grant,request.get('target_folder'))
        if library!=photo['library']:raise FileOperationError('different_library','暂不跨管理库移动照片',403)
        for resource in resources:
            kind=resource.get('file_type')
            if kind not in (1,2,3):continue
            bit={1:1,2:2,3:4}[kind]
            if not dest['file_types'] & bit or (kind!=2 and (dest['small_image_filter'] or 0)>max(resource['width'] or 0,resource['height'] or 0)):
                raise FileOperationError('excluded_target','目标目录的筛选会隐藏照片或配套资源，请选择其他目录')
        target=Path(dest['path']);target_folder_id=dest['id'];target_album_id=dest['album_id']
    original_stem=Path(name).stem
    if operation=='rename':resources[0]['suffix']=Path(name).suffix
    member_ids={item['id'] for item in resources if item['id'] is not None}
    with cat.db(photo['library']) as c:
        reserved_names={os.path.normcase(row['name']) for row in c.execute('SELECT id,name FROM afiles WHERE folder_id=?',(target_folder_id,)) if row['id'] not in member_ids}
    for attempt in range(MAX_RENAME_ATTEMPTS+1):
        stem=original_stem+(f' ({attempt})' if attempt else '')
        for item in resources:
            item['destination']=str(target/(stem+item['suffix'])) if operation!='delete' else None
            item['new_name']=stem+item['suffix']
        keys=[os.path.normcase(item['destination']) for item in resources if item['destination']]
        if len(keys)!=len(set(keys)):raise FileOperationError('component_collision','配套文件的新名称相互冲突，未拆分资源')
        collision=any(os.path.normcase(item['new_name']) in reserved_names or (os.path.lexists(item['destination']) and not os.path.samefile(item['source'],item['destination'])) for item in resources if item['destination'])
        if not collision:break
        if operation!='move' or request.get('on_conflict')!='rename':
            if operation=='move' and request.get('on_conflict')=='skip':return dict(skipped=True,position=current)
            raise FileOperationError('destination_exists','目标名称已存在，未覆盖文件',409)
    else:raise FileOperationError('no_free_name','未找到可用的新文件名')
    for item in resources:
        valid_name(item['new_name'])
    unchanged=operation!='delete' and all(item['source']==item['destination'] for item in resources)
    return dict(library=photo['library'],photo_id=photo['id'],image_hash=photo['image_hash'],photo_uuid=photo['uuid'],operation=operation,
                base=current,folder_id=target_folder_id,album_id=target_album_id,resources=resources,unchanged=unchanged,
                result=dict(name=resources[0]['new_name'],folder=token(cat,photo['library'],target_folder_id),trashed=photo['trashed']))
