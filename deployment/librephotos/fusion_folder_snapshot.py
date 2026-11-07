"""Version3 snapshots for the existing directory journal, not another queue.

Read source/retired/parent state in one SQLite snapshot; validate through the
same write transaction that retires native rows. Existing version1/2 committed
receipts still finish their original IO cleanup without replaying metadata.
"""
import hashlib
from pathlib import Path
from fusion_file_operations import _json
from fusion_file_plan import FileOperationError
import fusion_folder_io as trees

VERSION=3

def _digest(value):return hashlib.sha256(_json(value).encode()).hexdigest()

def _snapshot(cat,library,root,c,strict):
    from fusion_local_folders import catalog_tree
    value=catalog_tree(cat,library,root,True,connection=c)
    if strict:
        ids={p['id'] for p in value['photos']}
        # Membership edits otherwise change only the global catalog revision;
        # they must not vanish when a target photo is retired. Keep references,
        # not another copy of its organization or binary image/vector data.
        value['memberships']=sorted([dict(r) for r in c.execute('''SELECT cf.*,i.token AS collection_incarnation
            FROM acollections_files cf LEFT JOIN fusion_album_incarnations i ON i.kind='album' AND i.local_id=cf.collection_id''') if r['file_id'] in ids],key=_json)
    else:
        # Move/rename preserve these IDs and edit only their folder pointers.
        # New captions/tags/favorites/vectors/people can travel with them.
        for photo in value['photos']:photo.pop('version',None)
    return value

def _parent(c,path):
    if path is None:return None
    path=Path(path)
    return dict(path=str(path),identity=trees.identity(path),folders=sorted([dict(r) for r in c.execute('SELECT * FROM afolders') if Path(r['path']).resolve()==path.resolve()],key=lambda r:r['id']))

def bind(cat,plan):
    from fusion_local_folders import catalog_tree
    library=plan['library'];strict=plan['action'] in ('copy','delete','move_out')
    with cat.db(library) as c:
        c.execute('BEGIN DEFERRED')
        # Recheck the exact fields on which the preceding layout/filter plan
        # was based, rather than combining two different catalog snapshots.
        old=catalog_tree(cat,library,plan['source'],plan['action']=='copy',connection=c)
        retired=catalog_tree(cat,library,plan['destination'],plan['action']=='copy',connection=c) if plan['retired_catalog'] is not None else None
        if old!=plan['catalog'] or retired!=plan['retired_catalog']:raise FileOperationError('folder_changed','目录管理信息在规划期间变化，请刷新后重试',409)
        source=_snapshot(cat,library,plan['source'],c,strict)
        target=_snapshot(cat,library,plan['destination'],c,True) if plan['retired_catalog'] is not None else None
        parent=_parent(c,str(Path(plan['destination']).parent) if plan['destination'] else None)
    plan['catalog']=source;plan['retired_catalog']=target;plan['catalog_version']=VERSION
    plan['base']=dict(plan['base'],snapshot_version=VERSION,catalog_sha256=_digest(source),destination=plan['destination'],retired_catalog_sha256=_digest(target),retired_shape_sha256=_digest(trees.signature(plan['retired']) if plan['retired'] else None),target_parent=parent)
    if parent:plan.update(target_parent=parent['path'],target_parent_identity=parent['identity'])
    return plan

def check_parent(plan):
    if plan.get('target_parent_identity') and not trees.is_identity(plan['target_parent'],plan['target_parent_identity']):raise FileOperationError('target_changed','目标父目录身份已变化，未采用旧目录任务',409)

def verify(cat,library,plan,c):
    check_parent(plan)
    strict=plan['action'] in ('copy','delete','move_out')
    source=_snapshot(cat,library,plan['source'],c,strict)
    target=_snapshot(cat,library,plan['destination'],c,True) if plan['retired_catalog'] is not None else None
    if source!=plan['catalog'] or target!=plan['retired_catalog']:raise FileOperationError('folder_changed','来源或待移除目录的照片、归属或设置已变化，正在恢复原位置',409)
    parent=_parent(c,plan.get('target_parent'))
    if parent!=plan['base']['target_parent']:raise FileOperationError('target_changed','目标父目录的管理设置已变化，正在恢复原位置',409)
