"""Copy/import dialect of the existing native file journal and IO executor.

Metadata is supplied by the original Rust scanner, bound to the exact source
bytes. This module never decodes a photo or creates another image index.
"""
import hashlib
from functools import lru_cache
import json
import os
from pathlib import Path
import re
import time
import uuid

import fusion_file_io as files
from fusion_catalog import NAMESPACE
from fusion_file_plan import FileOperationError,folder,token,valid_name,_resources
from fusion_file_operations import _json,read,actor_grant

ORIGIN='photo-fusion-desktop-file-v1'
FIELDS=('name_pinyin size file_type format_label created_at modified_at taken_date width height duration '
        'rotate comments e_make e_model e_date_time e_software e_artist e_copyright e_description e_lens_make '
        'e_lens_model e_exposure_bias e_exposure_time e_f_number e_focal_length e_iso_speed e_flash e_orientation '
        'gps_latitude gps_longitude gps_altitude geo_name geo_admin1 geo_admin2 geo_cc content_identifier '
        'media_subtype motion_photo_offset motion_photo_length motion_photo_detector_version motion_photo_source_sha256').split()


def _target(cat,spec):
    path=Path(spec['target_path']).resolve(strict=True)
    if not path.is_dir():raise FileOperationError('invalid_target','复制目标必须是现有文件夹')
    with cat.db(spec['library']) as c:
        rows=[dict(r) for r in c.execute('SELECT id,path FROM afolders')]
    found=[r for r in rows if Path(r['path']).resolve()==path]
    target_id=spec.get('target_folder_id')
    if target_id is not None and (type(target_id) is not int or not any(r['id']==target_id for r in found)):
        raise FileOperationError('invalid_target','目标文件夹编号或位置已变化',409)
    if len(found)>1:raise FileOperationError('ambiguous_target','目标对应多个管理目录，请先整理目录',409)
    if found:
        grant=dict(user_id=0,libraries=_json([spec['library']]))
        _,value=folder(cat,grant,token(cat,spec['library'],found[0]['id']))
        if Path(value['path']).resolve()!=path:raise FileOperationError('invalid_target','目标位置已变化',409)
        return path,value
    if spec['action']=='import':raise FileOperationError('invalid_target','导入目标尚未在当前资料库中建立',409)
    # An unindexed directory under a managed root is not an external export.
    for library in cat.config['libraries']:
        if not Path(library['database']).is_file():continue
        with cat.db(library['id']) as c:roots=[Path(r[0]).resolve() for r in c.execute('SELECT path FROM albums')]
        if any(path.is_relative_to(root) for root in roots):
            raise FileOperationError('managed_target','目标在受管理的图库中，请先添加或选择它的资料库目录',409)
    return path,None


def _validate(spec):
    if not isinstance(spec,dict) or spec.get('origin')!=ORIGIN or spec.get('scope')!='copy' or spec.get('action') not in ('copy','import'):
        raise FileOperationError('invalid_request','复制或导入请求无效')
    if spec.get('policy') not in ('keep_both','replace'):raise FileOperationError('invalid_conflict_policy','同名处理方式无效')
    rows=spec.get('resources')
    if not isinstance(rows,list) or not 1<=len(rows)<=64:raise FileOperationError('invalid_resources','配套文件列表无效')
    seen=set()
    for row in rows:
        if not isinstance(row,dict) or not isinstance(row.get('source'),str) or not Path(row['source']).is_absolute():raise FileOperationError('invalid_source','原片位置无效')
        key=os.path.normcase(str(Path(row['source']).resolve()))
        if key in seen:raise FileOperationError('invalid_resources','配套文件重复')
        seen.add(key)
        suffix=row.get('suffix')
        if not isinstance(suffix,str) or not suffix or '/' in suffix or '\\' in suffix:raise FileOperationError('invalid_name','配套文件后缀无效')
        valid_name('item'+suffix)
        metadata=row.get('metadata')
        expected=row.get('expected')
        if not isinstance(expected,dict) or not re.fullmatch('[a-f0-9]{64}',str(expected.get('sha256',''))) or any(type(expected.get(k)) is not int for k in ('size','mtime_ns')):raise FileOperationError('invalid_metadata','配套文件缺少原片版本')
        if metadata is not None:
            expected=row.get('expected')
            if not isinstance(metadata,dict) or metadata.get('file_type') not in (1,2,3) or not isinstance(expected,dict) or not re.fullmatch('[a-f0-9]{64}',str(expected.get('sha256',''))) or any(type(expected.get(k)) is not int for k in ('size','mtime_ns')):
                raise FileOperationError('invalid_metadata','原生媒体信息缺少原片版本')
        pair=row.get('pair')
        if pair is not None and (type(pair) is not int or not 0<=pair<len(rows) or rows[pair].get('metadata') is None or rows.index(row)==pair):raise FileOperationError('invalid_pair','配套媒体关系无效')
    if rows[0].get('metadata') is None:raise FileOperationError('unsupported_type','未找到支持的主照片或视频')


def check_metadata_source(item):
    expected=item['expected'];actual=item['original']
    if any(int(actual[k])!=expected[k] for k in ('size','mtime_ns')) or actual['sha256']!=expected['sha256'] or item.get('metadata') is not None and item['metadata'].get('size')!=int(actual['size']):
        raise FileOperationError('source_changed','原片在解析后已变化，未采用旧媒体信息',409)
    metadata=item.get('metadata') or {}
    if metadata.get('motion_photo_detector_version')==2:
        offset=metadata.get('motion_photo_offset');length=metadata.get('motion_photo_length');digest=metadata.get('motion_photo_source_sha256')
        if type(offset) is not int or offset<0 or (offset==0 and (length is not None or digest is not None)) or (offset>0 and (type(length) is not int or length<=0 or offset+length>expected['size'] or digest!=expected['sha256'])):
            raise FileOperationError('invalid_metadata','实况视频边界与原片版本不一致',409)


def make_plan(cat,request):
    spec=request['native'];_validate(spec)
    directories=None;duplicate=None
    if spec.get('organize'):
        from fusion_organize import target as organize_target,duplicates
        target,dest,directories=organize_target(cat,spec)
        for value in spec['resources']:
            metadata=value.get('metadata')
            if metadata:
                kind=metadata['file_type']
                if not dest['file_types']&{1:1,2:2,3:4}[kind] or kind!=2 and (dest['small_image_filter'] or 0)>max(metadata.get('width') or 0,metadata.get('height') or 0):raise FileOperationError('excluded_target','目标相册的格式或尺寸规则排除了此次媒体',409)
        duplicate=duplicates(cat,spec,target,dest)
        if duplicate and 'reuse_stem' not in duplicate:return dict(library=spec['library'],copy_catalog=True,skipped=True,result=duplicate)
    else:target,dest=_target(cat,spec)
    rows=spec['resources'];primary=Path(rows[0]['source'])
    staging=staging_plan(cat,spec)
    with cat.db(spec['library']) as c:
        existing=[dict(r) for r in c.execute('SELECT a.id,a.folder_id,a.name,a.live_photo_video_id,f.path,i.token,v.value AS revision FROM afiles a JOIN afolders f ON f.id=a.folder_id JOIN fusion_file_incarnations i ON i.file_id=a.id LEFT JOIN fusion_photo_versions v ON v.file_id=a.id')]
    names={r['name'].casefold() for r in existing if dest and r['folder_id']==dest['id']}
    for index in range(10000):
        stem=duplicate['reuse_stem'] if duplicate else primary.stem+('('+str(index)+')' if index else '')
        resources=[]
        for row in rows:
            name=valid_name(stem+row['suffix']);source=Path(row['source'])
            if not source.is_file():raise FileOperationError('missing_source','原片或配套文件不可用，未导入不完整资源')
            metadata=row.get('metadata')
            if dest and metadata:
                kind=metadata['file_type']
                if not dest['file_types']&{1:1,2:2,3:4}[kind] or kind!=2 and (dest['small_image_filter'] or 0)>max(metadata.get('width') or 0,metadata.get('height') or 0):
                    raise FileOperationError('excluded_target','目标相册的格式或尺寸规则排除了此次媒体',409)
            resources.append(dict(source=str(source),destination=str(target/name),name=source.name,new_name=name,id=None,
                                  folder_id=dest['id'] if dest else None,album_id=dest['album_id'] if dest else None,
                                  metadata=metadata,expected=row.get('expected'),pair=row.get('pair'),keep_source=True,reuse=bool(duplicate),consume_staged_source=bool(staging and staging['consume'])))
        keys=[r['new_name'].casefold() for r in resources]
        if len(keys)!=len(set(keys)):raise FileOperationError('component_collision','配套文件目标名称相互冲突')
        collisions=[r for r in resources if files.lexists(r['destination']) or r['new_name'].casefold() in names]
        if duplicate or not collisions or spec['policy']=='replace':break
    else:raise FileOperationError('no_free_name','未找到可用的复制名称')
    retired=[];seen=set()
    if spec['policy']=='replace':
        incoming={os.path.normcase(str(Path(r['source']).resolve())) for r in resources}
        for item in resources:
            path=Path(item['destination']);found=next((r for r in existing if Path(r['path']).resolve()==target and r['name'].casefold()==path.name.casefold()),None)
            if os.path.normcase(str(path.resolve())) in seen:continue
            if not files.lexists(path) and not found:continue
            if files.lexists(path) and any(os.path.samefile(files._native_path(r['source']),files._native_path(path)) for r in resources):raise FileOperationError('same_file','不能以原片自身或它的硬链接替换原片')
            old_group=None
            if found:
                owners=[r for r in existing if r['live_photo_video_id']==found['id']]
                if owners:raise FileOperationError('shared_target','目标是另一照片的配套文件，请选择完整照片组',409)
                photos=cat.photos(None,True,only_id=found['id'],library_id=spec['library'])
                if len(photos)!=1:raise FileOperationError('shared_target','目标照片身份不可用',409)
                old_group=_resources(cat,photos[0])
            for old in old_group or [dict(source=str(path),id=None,folder_id=None,album_id=None,name=path.name)]:
                key=os.path.normcase(str(Path(old['source']).resolve()))
                if key in incoming:raise FileOperationError('same_file','目标资源与原片共享，未执行替换')
                if key in seen:continue
                seen.add(key)
                saved=next((r for r in existing if r['id']==old['id']),None) if old['id'] else None
                retired.append(dict(old,destination=None,new_name=old['name'],retired=True,version=saved['revision'] if saved else None,incarnation=saved['token'] if saved else None))
    result=dict(library=spec['library'],copy_catalog=True,operation=spec['action'],native_origin=ORIGIN,owned_staging=staging,
                resources=resources+retired,folder_id=dest['id'] if dest else None,album_id=dest['album_id'] if dest else None,
                target_path=str(target),target_signature=files.stat_key(target) if target.exists() else None,target_root=dest['root_path'] if dest else None,
                base=dict(stat={key:str(value) for key,value in files.stat_key(primary).items()}),result=dict(path=resources[0]['destination'],skipped=bool(duplicate)),photo_uuid=None)
    if directories:result['organize_directories']=directories
    return result


def staging_plan(cat,spec):
    """Only native-created private inputs may be consumed after commit."""
    value=spec.get('input_intent',spec.get('owned_staging'))
    if value is None:return None
    if not isinstance(value,dict) or spec['action']!='import':raise FileOperationError('invalid_staging','导入暂存来源无效')
    path=Path(value.get('directory',''))
    base=(Path(cat.config['cachePath'])/'native-import-sources').resolve()
    if not path.is_absolute() or path.resolve().parent!=base or path.name!=str(uuid.UUID(path.name)):
        raise FileOperationError('invalid_staging','导入暂存超出本程序目录')
    for candidate in [base,path]:
        stat=candidate.lstat()
        if candidate.is_symlink() or getattr(stat,'st_file_attributes',0)&0x400 or not candidate.is_dir():raise FileOperationError('invalid_staging','导入暂存目录已经变化')
    marker=path/'.photo-fusion-source.json';raw=marker.read_bytes()
    if len(raw)>16384:raise FileOperationError('invalid_staging','导入暂存记录过大')
    context=json.loads(raw)
    if context.get('origin')!='photo-fusion-native-import-source-v1' or context.get('id')!=path.name or context.get('library')!=spec['library'] or context.get('folder')!=spec['target_folder_id'] or context.get('target')!=spec['target_path']:
        raise FileOperationError('invalid_staging','导入暂存与原图库目标不一致')
    consume=bool(context.get('owned_sources',True))
    if bool(spec.get('owned_staging'))!=consume or consume and spec['owned_staging']!=value:raise FileOperationError('invalid_staging','导入暂存资源模式不一致')
    if consume and any(Path(r['source']).resolve().parent!=path.resolve() for r in spec['resources']):raise FileOperationError('invalid_staging','导入暂存不能清理其他原片')
    prepared_path=path/'.prepared.json'
    prepared_fingerprint,prepared,index,records=_prepared_input(str(prepared_path),_json(files.stat_key(prepared_path)))
    reserved={name:files.fingerprint(path/name) for name in ['.photo-fusion-source.json','.source.lock']}
    reserved['.prepared.json']=prepared_fingerprint
    if not isinstance(prepared,list) or not prepared:raise FileOperationError('invalid_staging','封存导入批次无效')
    if records.get(spec['operation_id'])!=spec:raise FileOperationError('invalid_staging','封存的导入任务内容已经变化')
    wanted={os.path.normcase(str(Path(r['source']).resolve())) for r in spec['resources']}
    references={key:index.get(key,[]) for key in wanted}
    for request in prepared:
        if request.get('origin')!=ORIGIN or request.get('library')!=spec['library'] or request.get('input_intent',request.get('owned_staging',{})).get('directory')!=str(path):raise FileOperationError('invalid_staging','封存批次来源或图库不一致')
    return dict(directory=str(path),identity=files.stat_key(path),reserved=reserved,references=references,consume=consume,operation_count=len(prepared))


@lru_cache(maxsize=2)
def _prepared_input(path,signature):
    fingerprint=files.fingerprint(path)
    if _json(files.stat_key(path))!=signature:raise FileOperationError('staging_changed','封存输入发生变化，已保留')
    raw=Path(path).read_bytes()
    if hashlib.sha256(raw).hexdigest()!=fingerprint['sha256'] or _json(files.stat_key(path))!=signature:raise FileOperationError('staging_changed','封存输入发生变化，已保留')
    prepared=json.loads(raw);index={};records={}
    for request in prepared:
        if request['operation_id'] in records:raise FileOperationError('invalid_staging','封存任务编号重复')
        records[request['operation_id']]=request
        identifier='desktop-file-'+str(uuid.UUID(request['operation_id']))
        for resource in request['resources']:
            key=os.path.normcase(str(Path(resource['source']).resolve()))
            index.setdefault(key,[]).append(identifier)
    return fingerprint,prepared,index,records


def can_consume_staged_source(cat,library,row,plan,item):
    """A shared XMP/AAE is kept until every dependent family committed."""
    key=os.path.normcase(str(Path(item['source']).resolve()))
    with cat.db(library) as c:
        for identifier in plan['owned_staging']['references'].get(key,[]):
            if identifier==row['operation_id']:continue
            other=c.execute('SELECT phase,result FROM fusion_file_operations WHERE user_id=0 AND operation_id=?',(identifier,)).fetchone()
            if not other or other['phase'] not in ('done','committed') or not other['result']:return False
    return True


def clean_staging(cat,library,row,plan):
    staging=plan.get('owned_staging')
    if not staging:return
    with cat.db(library) as c:
        counts=c.execute("""SELECT count(*) AS total,
            sum(phase IN ('done','committed') AND result IS NOT NULL) AS completed
            FROM fusion_file_operations WHERE user_id=0 AND json_valid(request)
            AND coalesce(json_extract(request,'$.native.input_intent.directory'),json_extract(request,'$.native.owned_staging.directory'))=?""",(staging['directory'],)).fetchone()
        if counts['total']!=staging['operation_count'] or counts['completed']!=staging['operation_count']:return
    path=Path(staging['directory'])
    if not path.exists():return
    if not files._identity_matches(files.stat_key(path),staging['identity']):return
    names={p.name for p in path.iterdir()};reserved=staging['reserved']
    if names-set(reserved):return  # Another family, changed input or user file remains.
    if any(name in names and not files.matches(path/name,expected) for name,expected in reserved.items()):return
    # Non-recursive cleanup of only the unchanged private records. All media
    # sources were consumed by the journal's identity-checked cleanup above.
    for name in ['.prepared.json','.photo-fusion-source.json','.source.lock']:
        if name in names:
            try:files.unlink(path/name)
            except OSError:return
    try:path.rmdir()
    except OSError:pass


def check_rows(c,plan):
    if plan.get('organize_directories'):
        from fusion_organize import register_directories
        register_directories(c,plan)
    target=Path(plan['target_path'])
    if not files._identity_matches(files.stat_key(target),plan['target_signature'],legacy=plan['target_signature'].get('identity')!='windows-file-id-v1'):raise FileOperationError('target_changed','目标文件夹在复制期间变化',409)
    if plan['folder_id'] is not None:
        row=c.execute('SELECT f.path,f.album_id,a.path AS root FROM afolders f JOIN albums a ON a.id=f.album_id WHERE f.id=?',(plan['folder_id'],)).fetchone()
        if not row or Path(row['path']).resolve()!=target or row['album_id']!=plan['album_id'] or Path(row['root']).resolve()!=Path(plan['target_root']).resolve():raise FileOperationError('target_changed','目标资料库目录在复制期间变化',409)
    for item in plan['resources']:
        if not item.get('retired') or item['id'] is None:continue
        row=c.execute('SELECT a.name,a.folder_id,i.token,v.value AS revision FROM afiles a JOIN fusion_file_incarnations i ON i.file_id=a.id LEFT JOIN fusion_photo_versions v ON v.file_id=a.id WHERE a.id=?',(item['id'],)).fetchone()
        if not row or (row['name'],row['folder_id'],row['token'],row['revision'])!=(item['name'],item['folder_id'],item['incarnation'],item['version']):raise FileOperationError('target_changed','待替换照片的身份或信息已经变化，未覆盖更新',409)


def commit(cat,library,row,plan,checkpoint):
    from fusion_file_execution import OperationCancelled
    actor_grant(cat,library,read(cat,library,row['user_id'],row['operation_id']))
    result=dict(plan['result'],resources=len(plan['resources']),file_id=None,photo_id=None)
    with cat.db(library,True) as c:
        c.execute('BEGIN IMMEDIATE');check_rows(c,plan)
        supported={column[1] for column in c.execute('PRAGMA table_info(afiles)')}
        if c.execute('SELECT cancel_requested FROM fusion_file_operations WHERE id=?',(row['id'],)).fetchone()[0]:raise OperationCancelled('复制或导入已取消')
        ids={}
        for item in plan['resources']:
            if item.get('retired') and item['id'] is not None:c.execute('DELETE FROM afiles WHERE id=?',(item['id'],))
        for index,item in enumerate(plan['resources']):
            if item.get('retired') or item.get('metadata') is None or plan['folder_id'] is None:continue
            if not files.matches(item['destination'],item['original'],original_identity=False):raise files.FileChanged('目标副本在登记前变化，未写入旧媒体信息')
            metadata=item['metadata'];values={key:metadata.get(key) for key in FIELDS if key in supported}
            inode=files.stat_key(item['destination'])['inode']&0xffffffffffffffff
            if inode>=1<<63:inode-=1<<64
            physical=os.stat(files._native_path(item['destination']))
            values.update(folder_id=plan['folder_id'],name=item['new_name'],name_pinyin=item['name_key'],inode=inode,created_at=int(getattr(physical,'st_birthtime',physical.st_ctime)),modified_at=int(physical.st_mtime),is_favorite=0,rating=0,has_tags=0,last_scan_time=int(time.time()*1000))
            keys=list(values)
            ids[index]=c.execute('INSERT INTO afiles('+','.join(keys)+') VALUES('+','.join('?' for _ in keys)+')',tuple(values[k] for k in keys)).lastrowid
        for index,id in ids.items():
            pair=plan['resources'][index].get('pair')
            if pair is not None and pair in ids:c.execute('UPDATE afiles SET live_photo_video_id=? WHERE id=?',(ids[pair],id))
        for value in plan.get('organize_directories',{}).get('capture_overrides',[]):
            index=value['resource']
            if index not in ids:raise FileOperationError('invalid_time','原生日期覆盖没有对应的新照片')
            c.execute('INSERT INTO fusion_capture_time(file_id,manual_seconds,source_seconds,updated_at) VALUES(?,?,?,?)',(ids[index],value['seconds'],plan['resources'][index]['metadata'].get('taken_date'),int(time.time())))
            c.execute('UPDATE afiles SET taken_date=? WHERE id=?',(value['seconds'],ids[index]))
        if ids:
            result['file_id']=ids[0];result['file_ids']=list(ids.values())
            result['photo_id']=str(uuid.uuid5(NAMESPACE,'pf_'+uuid.uuid5(NAMESPACE,library).hex+'_'+str(ids[0])))
            c.execute('UPDATE albums SET total=(SELECT count(*) FROM afiles a JOIN afolders f ON f.id=a.folder_id WHERE f.album_id=?),indexed=(SELECT count(*) FROM afiles a JOIN afolders f ON f.id=a.folder_id WHERE f.album_id=?) WHERE id=?',(plan['album_id'],plan['album_id'],plan['album_id']))
        c.execute("UPDATE fusion_file_operations SET phase='committed',result=?,updated_at=? WHERE id=?",(_json(result),int(time.time()),row['id']))
    checkpoint('committed');cat.changed()


def enqueue(cat,spec):
    _validate(spec)
    if spec.get('library')!=cat.config['currentLibrary']:raise FileOperationError('library_changed','图库已切换，请重新选择',409)
    identifier='desktop-file-'+str(uuid.UUID(spec['operation_id']))
    existing=read(cat,spec['library'],0,identifier)
    if existing:
        if json.loads(existing['request'])['native']!=spec:raise FileOperationError('operation_reused','操作编号已被其他内容使用',409)
        return spec['library'],existing
    if spec.get('organize'):
        from fusion_organize import read_intent
        read_intent(cat,spec)
    request=dict(operation_id=identifier,operation=spec['action'],native=spec,base=dict(name=Path(spec['file_path']).name))
    make_plan(cat,request)
    fingerprint=hashlib.sha256(_json({k:v for k,v in request.items() if k!='operation_id'}).encode()).hexdigest();now=int(time.time())
    with cat.state() as c:
        c.execute('INSERT OR IGNORE INTO operation_routes VALUES(?,?,?,?,?,?)',(0,identifier,'file',fingerprint,spec['library'],now))
        route=c.execute('SELECT * FROM operation_routes WHERE user_id=0 AND operation_id=?',(identifier,)).fetchone()
        if route['fingerprint']!=fingerprint or route['library']!=spec['library']:raise FileOperationError('operation_reused','操作编号已被其他内容使用',409)
    with cat.db(spec['library'],True) as c:
        c.execute("INSERT OR IGNORE INTO fusion_file_operations(user_id,operation_id,fingerprint,kind,phase,desktop,request,created_at,updated_at) VALUES(0,?,?,?,'queued',1,?,?,?)",(identifier,fingerprint,spec['action'],_json(request),now,now))
    return spec['library'],read(cat,spec['library'],0,identifier)
