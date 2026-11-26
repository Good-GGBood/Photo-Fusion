"""Directory copy dialect over the existing directory IO and shared journal."""
import hashlib,json,os,time,uuid
from pathlib import Path,PurePosixPath
import fusion_file_io as files
import fusion_folder_io as tree_io
from fusion_file_plan import FileOperationError,valid_name
from fusion_file_operations import _json,_update,read
from fusion_copy_files import FIELDS

def relative(value):
    path=PurePosixPath(value)
    if path.is_absolute() or '..' in path.parts or '\\' in value or ':' in value:raise FileOperationError('invalid_metadata','目录媒体路径无效')
    return str(path)

def manifest(cat,spec):
    if spec.get('target_album_id',0)<=0:return None
    value=spec.get('metadata_manifest',{});path=Path(value.get('path',''))
    root=(Path(cat.config['cachePath'])/'native-tree-inputs').resolve()
    if not path.is_absolute() or path.resolve().parent!=root or path.suffix!='.json' or str(uuid.UUID(path.stem))!=path.stem:raise FileOperationError('invalid_metadata','目录媒体输入超出本程序暂存范围')
    fingerprint=files.fingerprint(path)
    if int(fingerprint['size'])>64*1024*1024 or fingerprint['sha256']!=value.get('sha256'):raise FileOperationError('invalid_metadata','目录媒体输入已经变化')
    raw=Path(files._native_path(path)).read_bytes()
    if hashlib.sha256(raw).hexdigest()!=fingerprint['sha256'] or not files.matches(path,fingerprint):raise FileOperationError('invalid_metadata','目录媒体输入在读取时变化')
    data=json.loads(raw)
    if data.get('origin')!='photo-fusion-folder-copy-input-v1' or data.get('library')!=spec['library'] or data.get('target_album_id')!=spec['target_album_id'] or not os.path.samefile(data['source'],spec['folder_path']) or not os.path.samefile(data['target_path'],spec['target_path']):raise FileOperationError('invalid_metadata','目录媒体输入的图库或位置不一致')
    data['input_owner']=dict(path=str(path),fingerprint=fingerprint)
    return data

def build(cat,spec,checksums,metadata):
    from fusion_local_folders import catalog_tree,protect,within
    source=Path(os.path.abspath(spec['folder_path']));protect(cat,source,copy_source=True)
    state=catalog_tree(cat,spec['library'],source,True)
    if not any(f['id']==spec['folder_id'] and Path(f['path'])==source for f in state['folders']):raise FileOperationError('folder_changed','来源目录编号或位置已变化',409)
    parent=Path(spec['target_path']).resolve(strict=True)
    if not parent.is_dir() or within(parent,source.resolve()):raise FileOperationError('invalid_target','不能复制到原目录或它的子目录')
    target_album=None
    with cat.db(spec['library']) as c:
        from fusion_folder_recycle import active_ids
        if spec['folder_id'] in active_ids(c):raise FileOperationError('folder_recycled','来源目录已在回收站，请先还原')
        if spec['target_album_id']>0:
            target=c.execute('SELECT id,album_id,path FROM afolders WHERE id=?',(spec.get('target_folder_id'),)).fetchone()
            target_album=c.execute('SELECT id,path,file_types,small_image_filter,excluded_folders FROM albums WHERE id=?',(spec['target_album_id'],)).fetchone()
            if not target or not target_album or target['album_id']!=target_album['id'] or Path(target['path']).resolve()!=parent or not parent.is_relative_to(Path(target_album['path']).resolve()):raise FileOperationError('invalid_target','复制目标的资料库或目录已经变化',409)
            target_album=dict(target_album)
            if target['id'] in active_ids(c):raise FileOperationError('folder_recycled','目标目录在回收站中')
        else:
            for lib in cat.config['libraries']:
                with cat.db(lib['id']) as other:
                    if any(parent.is_relative_to(Path(r[0]).resolve()) for r in other.execute('SELECT path FROM albums')):raise FileOperationError('managed_target','目标在图库中，请选择对应资料库')
        indexed={os.path.normcase(r[0]) for r in c.execute('SELECT path FROM afolders')}
    for attempt in range(1000):
        destination=parent/(source.name+(f' ({attempt})' if attempt else ''))
        if spec['policy']=='replace' or not tree_io.lexists(destination) and os.path.normcase(str(destination)) not in indexed:break
    else:raise FileOperationError('no_free_name','未找到可用的目录名称')
    if destination==source or within(source,destination):raise FileOperationError('invalid_target','复制目标不能覆盖原目录或它的父目录')
    # An export parent may be outside a managed root while its chosen child
    # contains that root. Do not replace another catalog through that route.
    for lib in cat.config['libraries']:
        with cat.db(lib['id']) as c:
            for row in c.execute('SELECT path FROM albums'):
                configured=Path(row[0]).resolve()
                if (not target_album or lib['id']!=spec['library']) and (within(destination,configured) or within(configured,destination)):
                    raise FileOperationError('managed_target','目标与已配置的图库根目录重叠，请选择该图库内的普通目录',409)
    protect(cat,destination)
    original=tree_io.inventory(source,checksums);retired=None
    if tree_io.lexists(destination):
        if spec['policy']!='replace' or not destination.is_dir():raise FileOperationError('target_exists','同名目标不是可替换目录')
        retired=tree_io.inventory(destination,checksums)
    retired_catalog=catalog_tree(cat,spec['library'],destination,True)
    if retired_catalog['folders'] and not retired and spec['policy']!='replace':raise FileOperationError('target_exists','目标已有管理记录')
    if target_album:
        if not metadata:raise FileOperationError('invalid_metadata','目录复制缺少原生媒体信息')
        folders={relative(p) for p in metadata['folders']}
        if '.' not in folders or not folders<=original['directories'].keys():raise FileOperationError('invalid_metadata','目录媒体信息的文件夹不完整')
        names={relative(item['relative']) for item in metadata['items']}
        if len(names)!=len(metadata['items']):raise FileOperationError('invalid_metadata','目录媒体信息重复')
        excluded=json.loads(target_album['excluded_folders'] or '[]')
        if any(p in excluded for folder in folders for p in (destination/Path(folder)).relative_to(Path(target_album['path']).resolve()).parts):raise FileOperationError('excluded_target','目标目录被资料库规则排除')
        for item in metadata['items']:
            name=relative(item['relative']);value=original['files'].get(name);m=item['metadata'];expected=item['expected'];kind=m.get('file_type')
            if value is None or any(int(value[k])!=expected[k] for k in ('size','mtime_ns')) or checksums and value['sha256']!=expected['sha256'] or m.get('size')!=expected['size']:raise FileOperationError('source_changed','目录原片在解析后已经变化',409)
            if str(PurePosixPath(name).parent) not in folders or kind not in (1,2,3) or item.get('pair_relative') is not None and item['pair_relative'] not in names:raise FileOperationError('invalid_metadata','目录内的配套资源关系无效')
            if not target_album['file_types']&{1:1,2:2,3:4}[kind] or kind!=2 and (target_album['small_image_filter'] or 0)>max(m.get('width') or 0,m.get('height') or 0):raise FileOperationError('excluded_target','目标资料库规则会排除照片或配套资源')
    base=dict(name=source.name,root=tree_io.identity(source),catalog_sha256=hashlib.sha256(_json(state).encode()).hexdigest(),shape_sha256=hashlib.sha256(_json(tree_io.signature(original)).encode()).hexdigest())
    return dict(library=spec['library'],scope='folder',source=str(source),destination=str(destination),action='copy',original=original,catalog=state,retired=retired,retired_catalog=retired_catalog,target_album=target_album,base=base,unchanged=False,catalog_version=2,copy_metadata=metadata,target_parent=str(parent),target_parent_identity=tree_io.identity(parent))

def check_parent(plan):
    if plan.get('target_parent_identity') and not tree_io.is_identity(plan['target_parent'],plan['target_parent_identity']):raise FileOperationError('target_changed','目标父目录的身份已经变化',409)


def cleanup_input(plan):
    owner=(plan.get('copy_metadata') or {}).get('input_owner')
    if owner and files.matches(owner['path'],owner['fingerprint']):
        try:files.unlink(owner['path'])
        except OSError:pass

def commit(cat,library,row,plan,checkpoint):
    from fusion_local_folders import catalog_tree
    from fusion_file_execution import OperationCancelled
    from fusion_native import call
    check_parent(plan)
    if not tree_io.matches(plan['destination'],plan['original'],False) or not tree_io.matches(plan['source'],plan['original']):raise files.FileChanged('复制目录的内容已经变化')
    data=plan.get('copy_metadata');keys={}
    if data:
        names=sorted({Path(p['relative']).name for p in data['items']})
        for offset in range(0,len(names),32):
            chunk=names[offset:offset+32];values=call(cat.config,'file_name_keys',dict(names=chunk))['keys']
            if len(values)!=len(chunk):raise FileOperationError('name_keys','原生文件名排序信息不完整')
            keys.update(zip(chunk,values))
    with cat.db(library,True) as c:
        c.execute('BEGIN IMMEDIATE')
        if plan.get('catalog_version')==3:
            from fusion_folder_snapshot import verify
            verify(cat,library,plan,c)
        elif catalog_tree(cat,library,plan['source'],True,connection=c)!=plan['catalog'] or catalog_tree(cat,library,plan['destination'],True,connection=c)!=plan['retired_catalog']:raise FileOperationError('folder_changed','来源或待替换目录的管理信息已变化，未覆盖更新',409)
        if c.execute('SELECT cancel_requested FROM fusion_file_operations WHERE id=?',(row['id'],)).fetchone()[0]:raise OperationCancelled('目录复制已取消')
        for p in plan['retired_catalog']['photos']:c.execute('DELETE FROM afiles WHERE id=?',(p['id'],))
        for f in plan['retired_catalog']['folders']:c.execute('DELETE FROM afolders WHERE id=?',(f['id'],))
        folder_ids={};photo_ids={}
        if data:
            album=plan['target_album']['id'];root=Path(plan['destination'])
            for name in sorted(data['folders'],key=lambda p:(len(PurePosixPath(p).parts),p)):
                path=root/Path(name);stat=os.stat(files._native_path(path));inode=tree_io.identity(path)['inode']&0xffffffffffffffff
                if inode>=1<<63:inode-=1<<64
                has_children=any(str(PurePosixPath(other).parent)==name for other in data['folders'] if other!=name)
                folder_ids[name]=c.execute('INSERT INTO afolders(album_id,name,path,created_at,modified_at,is_favorite,is_excluded_from_search,has_subfolders,inode) VALUES(?,?,?,?,?,0,0,?,?)',(album,path.name,str(path),int(getattr(stat,'st_birthtime',stat.st_ctime)),int(stat.st_mtime),int(has_children),inode)).lastrowid
            for item in data['items']:
                name=item['relative'];path=root/Path(name);m=item['metadata'];values={k:m.get(k) for k in FIELDS}
                inode=files.stat_key(path)['inode']&0xffffffffffffffff
                if inode>=1<<63:inode-=1<<64
                stat=os.stat(files._native_path(path))
                values.update(folder_id=folder_ids[str(PurePosixPath(name).parent)],name=path.name,name_pinyin=keys[path.name],inode=inode,created_at=int(getattr(stat,'st_birthtime',stat.st_ctime)),modified_at=int(stat.st_mtime),is_favorite=0,rating=0,has_tags=0,last_scan_time=int(time.time()*1000))
                cols=list(values);photo_ids[name]=c.execute('INSERT INTO afiles('+','.join(cols)+') VALUES('+','.join('?' for _ in cols)+')',tuple(values[k] for k in cols)).lastrowid
            for item in data['items']:
                if item.get('pair_relative') is not None:c.execute('UPDATE afiles SET live_photo_video_id=? WHERE id=?',(photo_ids[item['pair_relative']],photo_ids[item['relative']]))
        result=dict(path=plan['destination'],folders=len(folder_ids),photos=len(photo_ids),resources=len(plan['original']['files']),folder_operation=True,warnings=[])
        c.execute("UPDATE fusion_file_operations SET phase='committed',result=?,updated_at=? WHERE id=?",(_json(result),int(time.time()),row['id']))
    checkpoint('committed');cat.changed()
