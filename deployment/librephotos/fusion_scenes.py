"""Derived scene albums over the native index, with durable jobs and safe mirrors.

The cached values are label memberships/provenance, never image embeddings or a
second directory index. Core photo sync never waits for inference or a model.
"""
import json
import hashlib
from pathlib import Path
import re
import struct
import time
import uuid
from fusion_native import call, NativeUnavailable
from fusion_media import VIDEO

SPEC=json.loads(Path(__file__).with_suffix('.json').read_text(encoding='utf-8'))
DEFINITIONS=SPEC['categories']

def schema(cat):
    import fusion_analysis
    fusion_analysis.schema(cat)
    with cat.state() as c:
        c.executescript("""BEGIN IMMEDIATE;
          CREATE TABLE IF NOT EXISTS scene_cache(library TEXT PRIMARY KEY,stamp TEXT,payload TEXT NOT NULL DEFAULT '{}',updated INTEGER NOT NULL DEFAULT 0,last_error TEXT);
          CREATE INDEX IF NOT EXISTS analysis_scene_latest ON analysis_jobs(library,id DESC) WHERE kind='scenes';
          CREATE INDEX IF NOT EXISTS analysis_scene_active ON analysis_jobs(library,id) WHERE kind='scenes' AND cancel=0 AND state IN ('pending','running');
          CREATE INDEX IF NOT EXISTS analysis_semantic_active_library ON analysis_jobs(library) WHERE kind='semantic' AND cancel=0 AND state IN ('pending','running');
        """)

def manifest(cat,libraries):
    result={}
    for start in range(0,len(libraries),128):
        ids=libraries[start:start+128];value=call(cat.config,'scene_manifest',dict(libraries=ids))
        rows=value.get('results') if isinstance(value,dict) else None
        if not isinstance(rows,list) or len(rows)!=len(ids):raise NativeUnavailable('电脑场景来源列表不完整')
        for id,row in zip(ids,rows,strict=True):
            if not isinstance(row,dict) or row.get('library')!=id or not isinstance(row.get('stamp'),str) or not re.fullmatch('[a-f0-9]{64}',row['stamp']):raise NativeUnavailable('电脑场景来源版本无效')
            result[id]=row['stamp']
    return result

def enqueue(cat,library,user_id,automatic=False,source_stamp=None):
    schema(cat)
    if library not in {l['id'] for l in cat.config['libraries']}:raise ValueError('场景图库不存在')
    # Native inference/RPC must stay outside the host-state write transaction.
    # Recheck its result against cache, subscription and indexing under the SAME
    # lock that merges/inserts work; a completed/cancelled task may have changed
    # those values after automatic() discovered an older snapshot.
    if automatic and source_stamp is None:source_stamp=manifest(cat,[library])[library]
    with cat.state() as c:
        c.execute('BEGIN IMMEDIATE')
        setting=c.execute("SELECT value FROM settings WHERE key='native_scenes_enabled'").fetchone()
        enabled=json.loads(setting[0]) if setting else {}
        if automatic:
            if not enabled.get(library,True):return None
            if c.execute("SELECT 1 FROM analysis_jobs WHERE kind='semantic' AND cancel=0 AND state IN ('pending','running') AND library=? LIMIT 1",(library,)).fetchone():return None
            cache=c.execute('SELECT stamp,updated,last_error FROM scene_cache WHERE library=?',(library,)).fetchone()
            if cache and (cache['stamp']==source_stamp or cache['last_error'] and cache['updated']>time.time()-30):return None
        else:
            enabled[library]=True
            c.execute("INSERT OR REPLACE INTO settings(key,value) VALUES ('native_scenes_enabled',?)",(json.dumps(enabled),))
        old=c.execute("SELECT * FROM analysis_jobs WHERE kind='scenes' AND library=? AND cancel=0 AND state IN ('pending','running') ORDER BY id LIMIT 1",(library,)).fetchone()
        if old:return dict(old)
        now=int(time.time());plan=json.dumps([dict(number=d['number']) for d in DEFINITIONS])
        id=c.execute("INSERT INTO analysis_jobs(job_id,library,user_id,state,created,updated,payload,kind) VALUES (?,?,?,'pending',?,?,?,'scenes')",(str(uuid.uuid4()),library,user_id,now,now,plan)).lastrowid
        return dict(c.execute('SELECT * FROM analysis_jobs WHERE id=?',(id,)).fetchone())

def automatic(cat,user_id):
    schema(cat);enabled=cat.setting('native_scenes_enabled') or {}
    libraries=[l['id'] for l in cat.config['libraries'] if Path(l['database']).is_file() and enabled.get(l['id'],True)]
    # A bulk indexing pass writes one vector per step. Classify its completed
    # snapshot rather than enqueueing a full eight-category job for every file.
    with cat.state() as c:busy={r[0] for r in c.execute("SELECT DISTINCT library FROM analysis_jobs WHERE kind='semantic' AND state IN ('pending','running') AND cancel=0")}
    libraries=[lib for lib in libraries if lib not in busy]
    if not libraries:return
    stamps=manifest(cat,libraries)
    with cat.state() as c:cache={r['library']:dict(r) for r in c.execute('SELECT * FROM scene_cache')}
    for library in libraries:
        row=cache.get(library)
        if row and (row['stamp']==stamps[library] or row['last_error'] and row['updated']>time.time()-30):continue
        enqueue(cat,library,user_id,automatic=True,source_stamp=stamps[library])

def _page(value,library,number,stamp,offset):
    if not isinstance(value,dict) or value.get('library')!=library or value.get('number')!=number or value.get('stamp')!=stamp:raise NativeUnavailable('场景来源已变化，等待重新分类')
    count=value.get('count');rows=value.get('items')
    if type(count) is not int or count<0 or not isinstance(rows,list) or len(rows)!=min(1000,max(0,count-offset)):raise NativeUnavailable('电脑场景分页不完整')
    seen=set()
    for row in rows:
        if not isinstance(row,dict) or type(row.get('id')) is not int or row['id']<=0 or row['id'] in seen or not isinstance(row.get('version'),str) or not re.fullmatch('0|[1-9][0-9]*',row['version']) or not isinstance(row.get('incarnation'),str) or not re.fullmatch('[a-f0-9]{32}',row['incarnation']) or not isinstance(row.get('vision_key'),str) or not re.fullmatch('[a-f0-9]{64}',row['vision_key']):raise NativeUnavailable('电脑场景照片版本无效')
        seen.add(row['id'])
    return count,rows

def step(cat):
    schema(cat);now=int(time.time());lease=uuid.uuid4().hex
    with cat.state() as c:
        c.execute('BEGIN IMMEDIATE')
        row=c.execute("SELECT * FROM analysis_jobs WHERE kind='scenes' AND cancel=0 AND state IN ('pending','running') AND ((state='pending' AND updated<=?) OR (state='running' AND updated<?)) ORDER BY id LIMIT 1",(now-3,now-120)).fetchone()
        if not row:return False
        row=dict(row);c.execute("UPDATE analysis_jobs SET state='running',lease=?,started=COALESCE(started,?),updated=? WHERE id=?",(lease,now,now,row['id']))
    def active(cursor):
        with cat.state() as c:
            return bool(c.execute("UPDATE analysis_jobs SET updated=?,cursor=? WHERE id=? AND lease=? AND cancel=0 AND state='running'",(int(time.time()),cursor,row['id'],lease)).rowcount)
    try:
        stamp=manifest(cat,[row['library']])[row['library']];payload={}
        for cursor,definition in enumerate(DEFINITIONS):
            members=[];offset=0;count=None;ids=set()
            while count is None or offset<count:
                if not active(cursor):return True
                reply=call(cat.config,'scene_page',dict(library=row['library'],number=definition['number'],stamp=stamp,offset=offset,limit=1000))
                total,items=_page(reply,row['library'],definition['number'],stamp,offset)
                if count is not None and count!=total:raise NativeUnavailable('场景照片集合已变化，等待重新分类')
                count=total
                for item in items:
                    if item['id'] in ids:raise NativeUnavailable('电脑返回了重复的场景照片')
                    ids.add(item['id'])
                members.extend(items);offset+=len(items)
            payload[str(definition['number'])]=members
        if manifest(cat,[row['library']])[row['library']]!=stamp:raise NativeUnavailable('场景来源已变化，等待重新分类')
        with cat.state() as c:
            c.execute('BEGIN IMMEDIATE')
            latest=c.execute("SELECT cancel,state,lease FROM analysis_jobs WHERE id=?",(row['id'],)).fetchone()
            if not latest or latest['cancel'] or latest['state']!='running' or latest['lease']!=lease:return True
            c.execute("INSERT INTO scene_cache(library,stamp,payload,updated,last_error) VALUES (?,?,?,?,NULL) ON CONFLICT(library) DO UPDATE SET stamp=excluded.stamp,payload=excluded.payload,updated=excluded.updated,last_error=NULL",(row['library'],stamp,json.dumps(payload,separators=(',',':')),int(time.time())))
            c.execute("UPDATE analysis_jobs SET state='done',cursor=8,finished=?,updated=?,last_error=NULL,lease=NULL WHERE id=?",(int(time.time()),int(time.time()),row['id']))
    except Exception as error:
        message=str(error)[:600]
        with cat.state() as c:
            c.execute('BEGIN IMMEDIATE')
            if c.execute("UPDATE analysis_jobs SET state=?,updated=?,last_error=?,lease=NULL WHERE id=? AND lease=? AND cancel=0",('pending' if isinstance(error,NativeUnavailable) else 'failed',int(time.time()),message,row['id'],lease)).rowcount:
                c.execute("INSERT INTO scene_cache(library,updated,last_error) VALUES (?,?,?) ON CONFLICT(library) DO UPDATE SET updated=excluded.updated,last_error=excluded.last_error",(row['library'],int(time.time()),message))
        if isinstance(error,NativeUnavailable):raise
    return True

def albums(cat,grant=None,*,photos=None):
    schema(cat)
    if photos is None:photos=cat.photos(grant)
    visible={(p['library'],p['id']):p for p in photos if not p['folder_search_excluded']}
    libraries=cat.libraries(grant);cache={}
    with cat.state() as c:
        for library in libraries:
            row=c.execute('SELECT * FROM scene_cache WHERE library=?',(library['id'],)).fetchone()
            if row:cache[library['id']]=dict(row)
    # Classification follows visual content. Caption/favorite/visibility edits
    # do not invalidate an unchanged image; permissions and visibility are
    # still checked freshly above. Changed vectors/source cannot reuse labels.
    payloads={lib:json.loads(row['payload']) for lib,row in cache.items()};vision={};changed={}
    for lib,payload in payloads.items():
        for members in payload.values():
            for member in members:
                p=visible.get((lib,member['id']))
                if p and str(p['version'])!=member['version']:changed.setdefault(lib,set()).add(member['id'])
    # Native versions already prove that unchanged records retain their vector.
    # Read/hash only changed candidates, once per photo across all eight labels.
    for lib,ids in changed.items():
        ids=sorted(ids)
        with cat.db(lib) as c:
            for start in range(0,len(ids),500):
                batch=ids[start:start+500]
                for row in c.execute('SELECT id,embeds,size,modified_at FROM afiles WHERE id IN ('+','.join('?' for _ in batch)+')',batch):
                    if not isinstance(row['embeds'],bytes):continue
                    vision[(lib,row['id'])]=hashlib.sha256(row['embeds']+struct.pack('<qq',row['size'],row['modified_at'] if row['modified_at'] is not None else -9223372036854775808)).hexdigest()
    result=[]
    for library in libraries:
        lib=library['id'];payload=payloads.get(lib,{})
        for d in DEFINITIONS:
            items=[]
            for member in payload.get(str(d['number']),[]):
                photo=visible.get((lib,member['id']))
                if photo and member.get('vision_key') is not None and photo['incarnation']==member['incarnation'] and (str(photo['version'])==member['version'] or vision.get((lib,member['id']))==member['vision_key']):items.append(photo)
            result.append(dict(id=cat.wire_id('scene',lib,d['number']),title=d['title'],thing_type='photo_fusion_scene',photo_count=len(items),cover_photos=[dict(image_hash=p['image_hash'],video=p['file_type']==VIDEO) for p in items[:4]],items=items,library=lib,source_id=d['id']))
    return result

def sync_rows(cat,grant):
    return [dict(id=a['id'],title=a['title'],photo_count=a['photo_count'],cover_hashes=[p['image_hash'] for p in a['items'][:4]]) for a in albums(cat,grant)]

def status(cat,grant):
    schema(cat);libs={l['id'] for l in cat.libraries(grant)}
    with cat.state() as c:
        c.execute('BEGIN DEFERRED')
        cache={};jobs={}
        for lib in sorted(libs):
            row=c.execute('SELECT library,updated,last_error,stamp FROM scene_cache WHERE library=?',(lib,)).fetchone()
            if row:cache[lib]=dict(row)
            row=c.execute("SELECT library,state,cursor,last_error FROM analysis_jobs WHERE kind='scenes' AND library=? ORDER BY id DESC LIMIT 1",(lib,)).fetchone()
            if row:jobs[lib]=dict(row)
    return dict(engine='photo-fusion-native',threshold=SPEC['threshold'],categories=len(DEFINITIONS),libraries=[dict(library=lib,**{k:v for k,v in cache.get(lib,{}).items() if k!='library'},job=jobs.get(lib)) for lib in sorted(libs)])

def handle(request,cat,grant,user_id,path):
    from django.http import JsonResponse
    if request.method!='GET':return JsonResponse({'detail':'场景分类随共享 AI 索引更新；手工标签请在标签中管理'},status=405)
    if path=='/api/scenes/status':return JsonResponse(status(cat,grant))
    rows=albums(cat,grant)
    if path=='/api/albums/thing/list':return JsonResponse({'results':[{k:v for k,v in a.items() if k not in ('items','library')} for a in rows]})
    match=re.fullmatch('/api/albums/thing/([0-9]+)',path)
    if match:
        wire=int(match[1]);cat.local_id('scene',wire,grant)
        album=next((a for a in rows if a['id']==wire),None)
        if album is None:raise PermissionError('场景相册不存在或未授权')
        return JsonResponse({'results':dict(id=wire,title=album['title'],grouped_photos=cat.groups(album['items'],user_id))})
    return JsonResponse({'detail':'场景相册接口不存在'},status=404)
