"""Date-directory dialect of the SAME copy journal, not another task queue."""
import hashlib,json,os,re,time,uuid
from functools import lru_cache
from pathlib import Path,PurePosixPath
import fusion_file_io as files
import fusion_folder_io as trees
from fusion_file_plan import FileOperationError,folder,token,valid_name
from fusion_file_operations import _json,read

def parts(relative):
    p=PurePosixPath(relative)
    if p.is_absolute() or '\\' in relative or any(x in ('..','.') for x in p.parts) or len(p.parts)>3:raise FileOperationError('invalid_layout','日期目录无效')
    for x in p.parts:valid_name(x)
    return list(p.parts)

def intent_root(cat,batch):
    return Path(cat.config['cachePath'])/'native-organize-inputs'/str(uuid.UUID(batch))

def read_intent(cat,spec):
    value=spec['organize'];root=intent_root(cat,value['batch']);manifest=root/'prepared.json'
    data,records=_intent(str(manifest),_json(files.stat_key(manifest)))
    if data.get('origin')!='photo-fusion-organize-input-v1' or data.get('library')!=spec['library'] or data.get('batch')!=value['batch'] or data.get('base_path')!=value['base_path'] or data.get('base_folder_id')!=value['base_folder_id'] or data.get('album_id')!=value['album_id']:raise FileOperationError('invalid_intent','日期整理批次与目标不一致')
    if root.is_symlink() or getattr(root.lstat(),'st_file_attributes',0)&0x400 or manifest.is_symlink():raise FileOperationError('invalid_intent','日期整理输入位置已经变化')
    if (root/'cancelled').exists():raise FileOperationError('organize_cancelled','这次日期整理已取消，请使用继续导入')
    if records.get(spec['operation_id'])!=spec:raise FileOperationError('invalid_intent','日期整理任务不属于原封存批次')
    return data

@lru_cache(maxsize=2)
def _intent(path,signature):
    before=files.fingerprint(path);raw=Path(path).read_bytes()
    if len(raw)>64*1024*1024 or hashlib.sha256(raw).hexdigest()!=before['sha256'] or _json(files.stat_key(path))!=signature:raise FileOperationError('invalid_intent','日期整理封存输入已变化')
    data=json.loads(raw);records={r['operation_id']:r for r in data['requests']}
    if len(records)!=len(data['requests']):raise FileOperationError('invalid_intent','日期整理任务编号重复')
    return data,records

def check_refs(c,refs):
    for ref in refs:
        row=c.execute('SELECT a.folder_id,a.name,i.token,v.value FROM afiles a JOIN fusion_file_incarnations i ON i.file_id=a.id LEFT JOIN fusion_photo_versions v ON v.file_id=a.id WHERE a.id=?',(ref['id'],)).fetchone()
        if not row or tuple(row)!=(ref['folder_id'],ref['name'],ref['token'],ref['revision']):raise FileOperationError('source_changed','原片的图库信息已变化，请重新按日期整理',409)

def target(cat,spec):
    value=spec['organize'];relative=parts(value['relative'])
    _,base=folder(cat,dict(user_id=0,libraries=_json([spec['library']])),token(cat,spec['library'],value['base_folder_id']))
    root=Path(base['path']).resolve(strict=True)
    if base['album_id']!=value['album_id'] or root!=Path(value['base_path']).resolve(strict=True):raise FileOperationError('target_changed','日期整理的目标资料库已变化',409)
    source=Path(value['source_root']).resolve(strict=True)
    if source==root or source.is_relative_to(root) or root.is_relative_to(source):raise FileOperationError('nested_source','The import source and destination folders cannot contain one another')
    leaf=root.joinpath(*relative)
    if Path(spec['target_path'])!=leaf:raise FileOperationError('invalid_layout','日期整理位置与批次不一致')
    excluded=json.loads(base['excluded_folders'] or '[]')
    if any(p in excluded or p.startswith('.') for p in leaf.relative_to(Path(base['root_path']).resolve()).parts):raise FileOperationError('excluded_target','日期目录被资料库规则排除')
    directory=[];parent=root
    with cat.db(spec['library']) as c:
        check_refs(c,value.get('source_refs',[]))
        from fusion_folder_recycle import active_ids
        recycled=active_ids(c)
        for component in relative:
            path=parent/component;exists=os.path.lexists(path)
            if exists:
                if not trees.is_identity(path,trees.identity(path)) or not path.is_dir():raise FileOperationError('invalid_target','日期目录包含链接或非目录内容')
            indexed=[dict(r) for r in c.execute('SELECT id,album_id,path FROM afolders WHERE path=?',(str(path),))]
            if len(indexed)>1 or any(r['album_id']!=base['album_id'] for r in indexed):raise FileOperationError('invalid_target','日期目录与资料库记录不一致')
            if any(r['id'] in recycled for r in indexed):raise FileOperationError('folder_recycled','日期目录已在回收站，请先还原')
            directory.append(dict(path=str(path),parent=str(parent),identity=trees.identity(path) if exists else None,existed=exists,folder_id=indexed[0]['id'] if indexed else None))
            parent=path
    dest=dict(base,id=directory[-1]['folder_id'] if directory else base['id'],path=str(leaf))
    return leaf,dest,dict(base_path=str(root),base_identity=trees.identity(root),base_folder_id=base['id'],album_id=base['album_id'],root_path=base['root_path'],directories=directory,source_refs=value.get('source_refs',[]),capture_overrides=value.get('capture_overrides',[]),filters={k:base[k] for k in ['file_types','small_image_filter','excluded_folders']})

def create_directories(cat,library,row,plan,checkpoint):
    from fusion_file_execution import _persist_plan,_cancel_check
    info=plan['organize_directories']
    if not trees.is_identity(info['base_path'],info['base_identity']):raise files.FileChanged('日期整理的目标父目录已变化')
    parent_identity=info['base_identity']
    for index,entry in enumerate(info['directories']):
        _cancel_check(cat,library,row)
        if not trees.is_identity(entry['parent'],parent_identity):raise files.FileChanged('日期目录的父目录已变化')
        path=Path(entry['path']);owner=entry.get('owner')
        if entry['existed']:
            if not trees.is_identity(path,entry['identity']):raise files.FileChanged('原有日期目录已经变化')
        elif os.path.lexists(path):
            if owner and trees.is_identity(path,owner):pass
            elif owner:raise files.FileChanged('日期目录出现其他内容，未覆盖它')
            else:
                if not path.is_dir() or not trees.is_identity(path,trees.identity(path)):raise files.FileChanged('日期目录出现链接或其他文件')
                entry.update(existed=True,identity=trees.identity(path));_persist_plan(cat,library,row,plan)
        else:
            temporary=Path(entry.get('temporary') or path.parent/('.photofusion-dir-'+uuid.uuid4().hex))
            if not owner or not os.path.lexists(temporary):
                # A process may exit between mkdir and recording its ID. An
                # unconfirmed private path is preserved; choose a new one.
                if os.path.lexists(temporary):temporary=path.parent/('.photofusion-dir-'+uuid.uuid4().hex)
                entry.update(temporary=str(temporary),owner=None);_persist_plan(cat,library,row,plan)
                temporary.mkdir();checkpoint('organize_dir_unowned:'+str(index))
                owner=trees.identity(temporary);entry['owner']=owner;_persist_plan(cat,library,row,plan);checkpoint('organize_dir_owned:'+str(index))
            if not trees.is_identity(temporary,owner):raise files.RecoveryRequired('日期暂存目录身份变化，已保留')
            trees.rename(temporary,path);checkpoint('organize_dir_published:'+str(index))
        parent_identity=trees.identity(path);entry['identity']=parent_identity;_persist_plan(cat,library,row,plan)
    plan['target_signature']=files.stat_key(plan['target_path']);_persist_plan(cat,library,row,plan)

def check_directories(plan):
    info=plan['organize_directories']
    if not trees.is_identity(info['base_path'],info['base_identity']):raise files.FileChanged('目标父目录身份已变化')
    for entry in info['directories']:
        if not entry.get('identity') or not trees.is_identity(entry['path'],entry['identity']):raise files.FileChanged('日期目录身份已变化')

def register_directories(c,plan):
    info=plan['organize_directories'];check_directories(plan)
    check_refs(c,info.get('source_refs',[]))
    base=c.execute('SELECT album_id,path FROM afolders WHERE id=?',(info['base_folder_id'],)).fetchone()
    album=c.execute('SELECT path,file_types,small_image_filter,excluded_folders FROM albums WHERE id=?',(info['album_id'],)).fetchone()
    if not base or base['album_id']!=info['album_id'] or Path(base['path']).resolve()!=Path(info['base_path']) or not album or Path(album['path']).resolve()!=Path(info['root_path']).resolve():raise FileOperationError('target_changed','目标资料库记录已变化',409)
    if any(album[k]!=v for k,v in info['filters'].items()):raise FileOperationError('target_changed','目标资料库筛选规则已变化',409)
    parent_id=info['base_folder_id'];leaf_id=parent_id
    for entry in info['directories']:
        rows=c.execute('SELECT id,album_id FROM afolders WHERE path=?',(entry['path'],)).fetchall()
        if len(rows)>1 or rows and rows[0]['album_id']!=info['album_id'] or entry['folder_id'] is not None and (not rows or rows[0]['id']!=entry['folder_id']):raise FileOperationError('target_changed','日期目录编号已变化',409)
        if rows:leaf_id=rows[0]['id']
        else:
            p=Path(entry['path']);s=p.stat();inode=trees.identity(p)['inode']&0xffffffffffffffff
            if inode>=1<<63:inode-=1<<64
            leaf_id=c.execute('INSERT INTO afolders(album_id,name,path,created_at,modified_at,is_favorite,is_excluded_from_search,has_subfolders,inode) VALUES(?,?,?,?,?,0,0,0,?)',(info['album_id'],p.name,str(p),int(getattr(s,'st_birthtime',s.st_ctime)),int(s.st_mtime),inode)).lastrowid
        c.execute('UPDATE afolders SET has_subfolders=1 WHERE id=?',(parent_id,));parent_id=leaf_id
    plan['folder_id']=leaf_id

def rollback_directories(plan):
    info=plan['organize_directories'];entries=info['directories']
    for index in reversed(range(len(entries))):
        entry=entries[index]
        if entry['existed']:continue
        if not entry.get('owner'):
            # The write-ahead plan reserved this unpredictable private name
            # before mkdir. Recover only an EMPTY ordinary directory, never a
            # tree or a user destination, in the unchanged planned parent.
            temporary=entry.get('temporary')
            if temporary and os.path.lexists(temporary):
                path=Path(temporary);parent_owner=info['base_identity'] if index==0 else entries[index-1].get('identity')
                if not parent_owner or path.parent!=Path(entry['parent']) or not re.fullmatch(r'\.photofusion-dir-[a-f0-9]{32}',path.name) or not trees.is_identity(path.parent,parent_owner) or not path.is_dir() or not trees.is_identity(path,trees.identity(path)):raise files.RecoveryRequired('日期暂存位置已变化，已保留')
                try:path.rmdir()
                except OSError:raise files.RecoveryRequired('日期暂存出现其他内容，已保留供检查')
            continue
        for value in [entry['path'],entry.get('temporary')]:
            if value and os.path.lexists(value):
                if not trees.is_identity(value,entry['owner']):raise files.RecoveryRequired('日期目录的身份发生变化，已保留')
                try:Path(value).rmdir()
                except OSError:
                    if list(Path(value).iterdir()):continue  # User-added contents are never deleted.
                    raise

def duplicates(cat,spec,target,dest):
    """Compare the complete native family and all sidecars, not just its JPG."""
    if not target.is_dir():return None
    from fusion_copy_files import check_metadata_source
    from fusion_file_plan import _resources
    rows=spec['resources']
    for item in rows:check_metadata_source(dict(item,original=files.fingerprint(item['source'])))
    with cat.db(spec['library']) as c:
        ids=[r[0] for r in c.execute('SELECT a.id FROM afiles a JOIN afolders f ON f.id=a.folder_id WHERE f.path=? AND a.file_type=? AND a.size=?',(str(target),rows[0]['metadata']['file_type'],rows[0]['metadata']['size']))]
    for identifier in ids:
        values=cat.photos(None,True,only_id=identifier,library_id=spec['library'])
        if not values:continue
        photo=values[0]
        if not Path(photo['path']).is_file():continue
        try:group=_resources(cat,photo)
        except FileOperationError:continue
        if len(group)!=len(rows):continue
        stem=Path(photo['path']).stem;by_name={Path(p['source']).name.casefold():p for p in group}
        if all((stem+r['suffix']).casefold() in by_name and files.matches(by_name[(stem+r['suffix']).casefold()]['source'],files.fingerprint(r['source']),original_identity=False) for r in rows):
            # Do not skip a source with a distinct effective manual date.
            overrides=spec['organize'].get('capture_overrides',[]);same_time=True
            with cat.db(spec['library']) as c:
                for value in overrides:
                    member=by_name[(stem+rows[value['resource']]['suffix']).casefold()]
                    current=c.execute('SELECT taken_date FROM afiles WHERE id=?',(member['id'],)).fetchone() if member['id'] is not None else None
                    if not current or current[0]!=value['seconds']:same_time=False;break
            if not same_time:continue
            return dict(path=photo['path'],file_id=photo['id'],photo_id=photo['uuid'],skipped=True)
    with cat.db(spec['library']) as c:
        indexed={r[0].casefold() for r in c.execute('SELECT a.name FROM afiles a JOIN afolders f ON f.id=a.folder_id WHERE f.path=?',(str(target),))}
    for candidate in sorted(target.iterdir()):
        if not candidate.is_file() or candidate.name.startswith('.') or candidate.suffix.casefold()!=rows[0]['suffix'].casefold():continue
        names=[candidate.stem+r['suffix'] for r in rows]
        if any(name.casefold() in indexed for name in names):continue
        if all(files.matches(target/name,files.fingerprint(r['source']),original_identity=False) and files.stat_key(target/name)['mtime_ns']==r['expected']['mtime_ns'] for name,r in zip(names,rows,strict=True)):
            return dict(reuse_stem=candidate.stem)
    return None

def cancel(cat,batch,library):
    root=intent_root(cat,batch);root.mkdir(parents=True,exist_ok=True)
    if not root.is_dir() or root.is_symlink() or getattr(root.lstat(),'st_file_attributes',0)&0x400:raise FileOperationError('invalid_intent','日期整理暂存位置已变化')
    # The marker prevents a restart from enqueuing not-yet-accepted families.
    with (root/'cancelled').open('ab') as stream:stream.flush();os.fsync(stream.fileno())
    with cat.db(library,True) as c:
        c.execute("UPDATE fusion_file_operations SET cancel_requested=1 WHERE user_id=0 AND desktop=1 AND json_valid(request) AND json_extract(request,'$.native.organize.batch')=? AND phase NOT IN ('done','failed','cancelled')",(batch,))

def cleanup_intent(cat,spec):
    value=spec.get('organize')
    if not value:return
    root=intent_root(cat,value['batch']);manifest=root/'prepared.json'
    if not manifest.is_file():return
    raw=manifest.read_bytes();data=json.loads(raw)
    if data.get('origin')!='photo-fusion-organize-input-v1' or data.get('library')!=spec['library'] or data.get('batch')!=value['batch']:return
    with cat.db(spec['library']) as c:
        count=c.execute("SELECT count(*) FROM fusion_file_operations WHERE user_id=0 AND phase='done' AND json_valid(request) AND json_extract(request,'$.native.organize.batch')=?",(value['batch'],)).fetchone()[0]
    if count!=len(data['requests']) or (root/'cancelled').exists():return
    allowed={'prepared.json','context.json','input.lock'}
    if {p.name for p in root.iterdir()}-allowed:return
    owners={p.name:files.fingerprint(p) for p in root.iterdir()}
    if manifest.read_bytes()!=raw:return
    for name in ['prepared.json','context.json','input.lock']:
        try:
            if name in owners and files.matches(root/name,owners[name]):(root/name).unlink()
            elif (root/name).exists():return
        except FileNotFoundError:pass
        except OSError:return
    try:root.rmdir()
    except OSError:pass
