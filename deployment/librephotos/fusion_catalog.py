"""Photo Fusion is the catalog authority; LibrePhotos wire-format adapter.

Wire shapes follow MIT LibrePhotos packages/api-client at
3735817d309579eb17cd2051f8c353197f62857c. Existing SQLite rows stay in place.
"""
import base64
import contextlib
import datetime as dt
import hashlib
import io
import json
import math
import os
import re
from pathlib import Path
import sqlite3
import time
import threading
import uuid
from urllib.parse import quote
from fusion_media import VIDEO, RAW, media_kind, video_metadata

NAMESPACE = uuid.UUID('74746743-75ba-4524-a526-7251569f85f5')
SCHEMAS = set()
PHOTO_FEED_LOCK = threading.RLock()


def database_uri(path, write=False):
    database = Path(path)
    # SQLite rejects non-local URI authorities. Keep Windows UNC/device paths
    # in the path component, including the extended prefix needed by long paths.
    if os.name == 'nt' and database.drive.startswith('\\\\'):
        uri = 'file://' + quote(database.as_posix(), safe='/:')
    else:
        uri = database.as_uri()
    return uri + ('?mode=rw' if write else '?mode=ro')

def now_iso():
    return dt.datetime.now(dt.timezone.utc).isoformat()

def iso(value):
    return dt.datetime.fromtimestamp(value, dt.timezone.utc).isoformat() if value is not None else None

class Catalog:
    def __init__(self, config):
        from fusion_capture_time import computer_zone
        self.capture_zone = computer_zone()
        self.config = config
        self.host_db = Path(config['statePath'])
        self.host_db.parent.mkdir(parents=True, exist_ok=True)
        with self.state() as c:
            c.executescript('''
              CREATE TABLE IF NOT EXISTS grants(user_id INTEGER PRIMARY KEY, libraries TEXT NOT NULL, upload_library TEXT NOT NULL, enabled INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1);
              CREATE TABLE IF NOT EXISTS ids(id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, library TEXT NOT NULL, local_id INTEGER NOT NULL, UNIQUE(kind,library,local_id));
              CREATE TABLE IF NOT EXISTS feed_rows(user_id INTEGER, feed TEXT, entity TEXT, data TEXT NOT NULL, changed INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(user_id,feed,entity));
              CREATE INDEX IF NOT EXISTS feed_rows_changed ON feed_rows(user_id,feed,changed,entity);
              CREATE TABLE IF NOT EXISTS photo_feed_snapshots(user_id INTEGER PRIMARY KEY, fingerprint TEXT NOT NULL,total INTEGER NOT NULL);
              CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
              CREATE TABLE IF NOT EXISTS content_hashes(library TEXT,file_id INTEGER,md5 TEXT NOT NULL,size INTEGER,mtime INTEGER,PRIMARY KEY(library,file_id));
              CREATE TABLE IF NOT EXISTS place_keys(id INTEGER PRIMARY KEY AUTOINCREMENT,library TEXT NOT NULL,name_key TEXT NOT NULL,UNIQUE(library,name_key));
              CREATE TABLE IF NOT EXISTS smart_keys(id INTEGER PRIMARY KEY AUTOINCREMENT,library TEXT NOT NULL,source_id TEXT NOT NULL,UNIQUE(library,source_id));
              CREATE TABLE IF NOT EXISTS operation_routes(user_id INTEGER NOT NULL,operation_id TEXT NOT NULL,kind TEXT NOT NULL,fingerprint TEXT NOT NULL,library TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(user_id,operation_id));
            ''')
            if 'permissions' not in {row[1] for row in c.execute('PRAGMA table_info(grants)')}:
                c.execute("ALTER TABLE grants ADD COLUMN permissions TEXT NOT NULL DEFAULT '{\"upload\":true,\"edit\":true,\"delete\":false}'")
        for library in config['libraries']:
            path=Path(library['database'])
            if not path.is_file():continue
            key=(str(path),path.stat().st_ino)
            if key not in SCHEMAS:
                with self.db(library['id'],True) as c:
                    for name in ('fusion_state.sql','fusion_capture_time.sql','fusion_folder_recycle.sql','fusion_revisions.sql','fusion_discovery.sql','fusion_scene_revision.sql','fusion_tag_state.sql','fusion_shares_native.sql'):
                        c.executescript(Path(__file__).with_name(name).read_text(encoding='utf-8'))
                    if c.execute("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('persons','faces')").fetchone()[0]==2:
                        c.executescript(Path(__file__).with_name('fusion_faces.sql').read_text(encoding='utf-8'))
                        c.executescript(Path(__file__).with_name('fusion_face_visibility.sql').read_text(encoding='utf-8'))
                    # Older bridge uploads used RAW=3 for videos. Repair only
                    # the configured upload tree, once per catalog connection.
                    upload=Path(library['uploadPath']).resolve()
                    for row in c.execute('SELECT a.id,a.name,f.path FROM afiles a JOIN afolders f ON f.id=a.folder_id WHERE a.file_type=?',(RAW,)).fetchall():
                        if media_kind(row['name'])==VIDEO and (Path(row['path'])/row['name']).resolve().is_relative_to(upload):
                            c.execute('UPDATE afiles SET file_type=? WHERE id=?',(VIDEO,row['id']))
                SCHEMAS.add(key)

    @contextlib.contextmanager
    def state(self):
        c = sqlite3.connect(self.host_db, timeout=10)
        c.row_factory = sqlite3.Row
        c.execute('PRAGMA journal_mode=WAL')
        try:
            yield c
            c.commit()
        except Exception:
            c.rollback()
            raise
        finally:c.close()

    def setting(self, key, value=None):
        with self.state() as c:
            if value is not None:
                c.execute('INSERT OR REPLACE INTO settings VALUES (?,?)', (key, json.dumps(value)))
                return value
            row = c.execute('SELECT value FROM settings WHERE key=?', (key,)).fetchone()
            return json.loads(row[0]) if row else None

    def grants(self):
        with self.state() as c:
            return [dict(r) for r in c.execute('SELECT * FROM grants')]

    def grant(self, user_id):
        with self.state() as c:
            row = c.execute('SELECT * FROM grants WHERE user_id=?', (user_id,)).fetchone()
            return dict(row) if row else None

    def save_grant(self, user_id, libraries, upload_library, enabled, permissions=None):
        valid = {x['id'] for x in self.config['libraries']}
        if not libraries or not set(libraries) <= valid or upload_library not in libraries:
            raise ValueError('请选择有效图库及上传目标图库')
        with self.state() as c:
            old = c.execute('SELECT revision FROM grants WHERE user_id=?',(user_id,)).fetchone()
            revision = (old[0] if old else 0) + 1
            permissions={'upload':True,'edit':True,'delete':False} if permissions is None else permissions
            if set(permissions)-{'upload','edit','delete','share'} or any(type(v)!=bool for v in permissions.values()):raise ValueError('操作权限无效')
            c.execute('INSERT OR REPLACE INTO grants(user_id,libraries,upload_library,enabled,revision,permissions) VALUES (?,?,?,?,?,?)',
                      (user_id,json.dumps(sorted(set(libraries))),upload_library,int(enabled),revision,json.dumps(permissions)))
        return revision

    def libraries(self, grant=None):
        allowed = set(json.loads(grant['libraries'])) if grant else {self.config['currentLibrary']}
        return [x for x in self.config['libraries'] if x['id'] in allowed and Path(x['database']).is_file()]

    @contextlib.contextmanager
    def db(self, library, write=False):
        # Paths originate exclusively in the desktop manifest, never an HTTP parameter.
        path = next((x['database'] for x in self.config['libraries'] if x['id']==library), None)
        if not path or not Path(path).is_file():
            raise ValueError('图库不可用')
        c = sqlite3.connect(database_uri(path, write), uri=True, timeout=10)
        c.row_factory = sqlite3.Row
        c.execute('PRAGMA foreign_keys=ON')
        try:
            yield c
            if write: c.commit()
        except Exception:
            if write: c.rollback()
            raise
        finally:
            c.close()

    def wire_id(self, kind, library, local):
        with self.state() as c:
            c.execute('INSERT OR IGNORE INTO ids(kind,library,local_id) VALUES (?,?,?)',(kind,library,local))
            return c.execute('SELECT id FROM ids WHERE kind=? AND library=? AND local_id=?',(kind,library,local)).fetchone()[0]

    def local_id(self, kind, wire, grant=None):
        with self.state() as c:
            row = c.execute('SELECT library,local_id FROM ids WHERE kind=? AND id=?',(kind,int(wire))).fetchone()
        if not row or row['library'] not in {x['id'] for x in self.libraries(grant)}:
            raise PermissionError('无权访问此相册')
        return row['library'],row['local_id']

    def photos(self, grant=None, all_states=False, only_id=None, *, only_ids=None, library_id=None):
        if only_ids is not None:
            if only_id is not None or not isinstance(only_ids,list) or len(only_ids)>1000 or any(type(v) is not int or v<=0 for v in only_ids):raise ValueError('照片分页编号无效')
            if not only_ids:return []
        selected=only_ids if only_ids is not None else [int(only_id)] if only_id is not None else None
        markers=','.join('?' for _ in selected) if selected is not None else ''
        def rows(connection,sql,column):return connection.execute(sql+(f' WHERE {column} IN ({markers})' if selected is not None else ''),selected or ())
        result=[]
        with self.state() as state:
            content={(r['library'],r['file_id']):r for r in rows(state,'SELECT * FROM content_hashes','file_id')}
        for library in self.libraries(grant):
            if library_id is not None and library['id']!=library_id:continue
            with self.db(library['id']) as c:
                roots={r['id']:dict(r) for r in c.execute('SELECT * FROM albums')}
                states={r['file_id']:dict(r) for r in rows(c,'SELECT * FROM fusion_photo_state','file_id')}
                versions={r['file_id']:r['value'] for r in rows(c,'SELECT * FROM fusion_photo_versions','file_id')}
                capture_times={r['file_id']:dict(r) for r in rows(c,'SELECT * FROM fusion_capture_time','file_id')}
                incarnations={r['file_id']:r['token'] for r in rows(c,'SELECT * FROM fusion_file_incarnations','file_id')}
                pair_query='SELECT live_photo_video_id FROM afiles WHERE live_photo_video_id IS NOT NULL'+(f' AND live_photo_video_id IN ({markers})' if selected is not None else '')
                paired={r[0] for r in c.execute(pair_query,selected or ())}
                tags={}
                for t in rows(c,'SELECT ft.file_id,t.name FROM afile_tags ft JOIN atags t ON t.id=ft.tag_id','ft.file_id'):
                    tags.setdefault(t[0],[]).append(t[1])
                columns=','.join('a."'+r[1].replace('"','""')+'"' for r in c.execute('PRAGMA table_info(afiles)') if r[1]!='embeds')
                query='''SELECT '''+columns+''',f.path AS folder_path,f.album_id,
                    EXISTS(SELECT 1 FROM afolders xf WHERE xf.is_excluded_from_search=1
                      AND xf.album_id=f.album_id AND (f.path=xf.path OR instr(f.path,xf.path || ?)=1)) AS folder_search_excluded
                    FROM afiles a JOIN afolders f ON f.id=a.folder_id'''
                values=(os.sep,)
                if selected is not None:query+=f' WHERE a.id IN ({markers})';values+=tuple(selected)
                # Resolve each album root once for this query only. Keep verifying
                # every individual path (including symlinks) against that root.
                resolved_roots={}
                library_key=uuid.uuid5(NAMESPACE,library['id']).hex
                for raw in c.execute(query,values):
                    p=dict(raw);root=roots.get(p['album_id'])
                    state=states.get(p['id'],{})
                    if not all_states and (state.get('hidden') or state.get('trashed')):continue
                    if not root or p['id'] in paired or p['file_type'] not in (1,2,3): continue
                    bit={1:1,2:2,3:4}[p['file_type']]
                    if not (root.get('file_types',7)&bit):continue
                    path=Path(p['folder_path'])/p['name']
                    try:
                        relative=path.relative_to(root['path'])
                        if root['id'] not in resolved_roots:
                            resolved_roots[root['id']]=Path(root['path']).resolve()
                        if not path.resolve().is_relative_to(resolved_roots[root['id']]):continue
                    except ValueError:continue
                    if relative.parts and relative.parts[0] in json.loads(root.get('excluded_folders') or '[]'):continue
                    size_filter=root.get('small_image_filter',0) or 0
                    if p['file_type']!=VIDEO and size_filter and max(p['width'] or 0,p['height'] or 0)<size_filter:continue
                    p.update(library=library['id'],path=str(path),root_path=root['path'],tags=tags.get(p['id'],[]),root_name=root['name'])
                    p.update(hidden=bool(state.get('hidden')),trashed=bool(state.get('trashed')),trashed_at=state.get('trashed_at'),version=versions.get(p['id'],0))
                    capture=capture_times.get(p['id'])
                    p.update(incarnation=incarnations[p['id']],capture_manual=capture is not None,capture_source_seconds=capture['source_seconds'] if capture else p['taken_date'])
                    p['image_hash']='pf_'+library_key+'_'+str(p['id'])
                    p['uuid']=str(uuid.uuid5(NAMESPACE,p['image_hash']))
                    known=content.get((library['id'],p['id']))
                    if grant and grant.get('user_id') and known and known['size']==p['size'] and known['mtime']==p['modified_at']:
                        p['image_hash']=known['md5']+str(grant['user_id'])
                    result.append(p)
        return sorted(result,key=lambda p:(p['taken_date'] if p['taken_date'] is not None else p['created_at'] or 0,p['image_hash']),reverse=True)

    def photo(self, value, grant=None):
        value=str(value).removesuffix('.mp4')
        # Native media keys already carry an exact library and row identity.
        # Keep every normal visibility/root/path check, but do not resolve the
        # paths of thousands of unrelated originals for one thumbnail.
        if value.startswith('pf_'):
            match=re.fullmatch(r'pf_([0-9a-f]{32})_([1-9][0-9]{0,18})',value)
            candidates=[]
            if match and int(match[2])<=9223372036854775807:
                library=next((lib for lib in self.libraries(grant)
                    if uuid.uuid5(NAMESPACE,lib['id']).hex==match[1]),None)
                if library:
                    candidates=self.photos(grant,True,only_id=int(match[2]),library_id=library['id'])
        else:
            candidates=self.photos(grant,True)
        found=next((p for p in candidates if value in (p['image_hash'],p['uuid'])),None)
        if not found:raise PermissionError('照片不存在或未授权')
        return found

    @staticmethod
    def grid_type(p):
        if p['file_type'] == VIDEO:
            return 'video'
        if p.get('live_photo_video_id') or (p.get('motion_photo_offset') or 0) > 0:
            return 'motion_photo'
        return 'image'

    def pig(self,p,user_id):
        return dict(id=p['uuid'],image_hash=p['image_hash'],url=p['image_hash'],aspectRatio=(p['width'] or 1)/(p['height'] or 1),type=self.grid_type(p),date=iso(p['taken_date']),rating=1 if p['is_favorite'] else 0,video_length=str((p['duration'] or 0)/1000) if p['file_type']==VIDEO else '',location=p['geo_name'] or '',owner=dict(id=user_id,username='Photo Fusion',first_name='',last_name=''),shared_to=[],exif_gps_lat=p['gps_latitude'],exif_gps_lon=p['gps_longitude'])

    def detail(self,p,user_id,desktop=False):
        from fusion_people import photo_people
        x=self.pig(p,user_id)
        x.update(camera=' '.join(filter(None,[p['e_make'],p['e_model']])),exif_timestamp=iso(p['taken_date']),search_captions=p['comments'] or p['e_description'] or '',search_location=p['geo_name'] or '',captions_json={'user_caption':p['comments'] or '', 'photo_fusion':{'tags':p['tags']}},big_thumbnail_url='/media/thumbnails_big/'+p['image_hash'],small_square_thumbnail_url='/media/square_thumbnails_small/'+p['image_hash'],geolocation_json={},people=[],image_path=[p['path'] if desktop else p['name']],hidden=p['hidden'],public=False,in_trashcan=p['trashed'],trashed_at=iso(p['trashed_at']),removed=False,similar_photos=[],size=p['size'],shared_to=[],video=p['file_type']==VIDEO,height=p['height'],width=p['width'],shutter_speed=p['e_exposure_time'],fstop=None,iso=None,focal_length=None,focalLength35Equivalent=None,subjectDistance=None,digitalZoomRatio=None,lens=p['e_lens_model'],embedded_media=[{'id':p['image_hash']+'_motion','type':'video'}] if self.grid_type(p)=='motion_photo' else [])
        from fusion_capture_time import describe
        x['fusion_capture_time']=describe(p,self.capture_zone)
        x['people']=photo_people(self,p)
        return x

    def groups(self,photos,user_id,incomplete=False):
        groups={}
        for p in photos:
            from fusion_capture_time import day_key
            date=day_key(p['taken_date'],self.capture_zone)
            groups.setdefault(date,[]).append(p)
        return [dict(id=int(date.replace('-','')) if date else 1,date=date,location='',numberOfItems=len(items),incomplete=incomplete,items=[] if incomplete else [self.pig(p,user_id) for p in items]) for date,items in groups.items()]

    def albums(self,grant=None,*,photos=None):
        if photos is None:photos=self.photos(grant)
        by_lib={x['id']:x for x in self.libraries(grant)};result=[]
        for library in by_lib:
            with self.db(library) as c:
                for row in c.execute('SELECT id,name,created_at,updated_at FROM acollections ORDER BY sort_order,id'):
                    ids={x[0] for x in c.execute('SELECT file_id FROM acollections_files WHERE collection_id=?',(row['id'],))}
                    items=[p for p in photos if p['library']==library and p['id'] in ids]
                    result.append(dict(id=self.wire_id('album',library,row['id']),title=row['name'],items=items,created_on=iso(row['created_at']),updated_at=row['updated_at'],library=library,local_id=row['id'],folder=False))
                for row in c.execute('SELECT id,name,created_at,modified_at FROM albums ORDER BY id'):
                    items=[p for p in photos if p['library']==library and p['album_id']==row['id']]
                    result.append(dict(id=self.wire_id('root',library,row['id']),title=row['name'],items=items,created_on=iso(row['created_at']),updated_at=row['modified_at'] or 0,library=library,local_id=row['id'],folder=True))
        return result

    def album_wire(self,a,user_id):
        cover=self.pig(a['items'][0],user_id) if a['items'] else None
        return dict(id=a['id'],title=a['title'],cover_photo=cover,photo_count=len(a['items']),owner=dict(id=user_id,username='Photo Fusion',first_name='',last_name=''),shared_to=[],created_on=a['created_on'] or iso(1),favorited=False,locked=a['folder'])

    def tags(self,grant=None,*,photos=None):
        if photos is None:photos=self.photos(grant)
        result=[]
        for library in self.libraries(grant):
            lib=library['id']
            with self.db(lib) as c:
                for row in c.execute('SELECT id,name FROM atags ORDER BY name,id'):
                    items=[p for p in photos if p['library']==lib and row['name'] in p['tags']]
                    result.append(dict(id=self.wire_id('tag',lib,row['id']),name=row['name'],photo_count=len(items),cover_photos=[dict(image_hash=p['image_hash'],video=p['file_type']==VIDEO) for p in items[:4]],items=items))
        return result

    def places(self,grant=None,photos=None):
        """Use existing native reverse-geocoded province/city fields and GPS.

        Names are scoped by country/province, so equal city names never merge
        across regions or libraries. Stable key ids survive empty albums.
        """
        photos=self.photos(grant) if photos is None else photos
        groups={}
        for p in photos:
            if p['folder_search_excluded']:continue
            cc=(p['geo_cc'] or '').strip();province=(p['geo_admin1'] or '').strip();city=(p['geo_name'] or '').strip()
            if not province or not city:continue
            for level,parts,title in ((1,(cc,province),province),(2,(cc,province,city),city)):
                if not title:continue
                groups.setdefault((p['library'],level,parts,title),[]).append(p)
        result=[]
        for (lib,level,parts,title),items in sorted(groups.items()):
            key=json.dumps([level,*parts],ensure_ascii=False)
            with self.state() as c:
                c.execute('INSERT OR IGNORE INTO place_keys(library,name_key) VALUES (?,?)',(lib,key))
                local=c.execute('SELECT id FROM place_keys WHERE library=? AND name_key=?',(lib,key)).fetchone()[0]
            result.append(dict(id=self.wire_id('place',lib,local),title=title,geolocation_level=level,items=items,
                photo_count=len(items),cover_photos=[dict(image_hash=p['image_hash'],video=p['file_type']==VIDEO) for p in items[:4]]))
        return result

    def map_points(self,grant=None,photos=None):
        photos=self.photos(grant) if photos is None else photos
        points={}
        for p in self.map_photos(photos):
            lat,lon=p['gps_latitude'],p['gps_longitude']
            name=p['geo_name'] or p['geo_admin1'] or '未命名地点'
            points[(lat,lon,name)]=[lat,lon,name]
        return list(points.values())

    def map_photos(self,photos):
        result=[]
        for p in photos:
            if p['folder_search_excluded']:continue
            if p['hidden'] or p['trashed']:continue
            lat,lon=p['gps_latitude'],p['gps_longitude']
            if not isinstance(lat,(int,float)) or not isinstance(lon,(int,float)):continue
            if not math.isfinite(lat) or not math.isfinite(lon) or not -90<=lat<=90 or not -180<=lon<=180:continue
            result.append(p)
        return result

    def set_state(self,photos,field,value):
        if field not in ('hidden','trashed') or type(value)!=bool:raise ValueError('状态请求无效')
        chosen={}
        for p in photos:
            with self.db(p['library']) as c:
                ids={p['id']}
                if p['live_photo_video_id']:ids.add(p['live_photo_video_id'])
                for row in c.execute('SELECT id FROM afiles WHERE live_photo_video_id=?',(p['id'],)):ids.add(row[0])
                if p['content_identifier']:
                    ids.update(r[0] for r in c.execute('SELECT id FROM afiles WHERE folder_id=? AND content_identifier=? AND file_type<>? AND (file_type=? OR ?=?)',(p['folder_id'], p['content_identifier'], p['file_type'], VIDEO, p['file_type'], VIDEO)))
                chosen.setdefault(p['library'],set()).update(ids)
        for lib,ids in chosen.items():
            with self.db(lib,True) as c:
                for file_id in ids:
                    c.execute('INSERT OR IGNORE INTO fusion_photo_state(file_id) VALUES (?)',(file_id,))
                    if field=='trashed':
                        c.execute('UPDATE fusion_photo_state SET trashed=?,trashed_at=? WHERE file_id=?',(int(value),int(time.time()) if value else None,file_id))
                        if value and c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='duplicate_group_items'").fetchone():c.execute('DELETE FROM duplicate_group_items WHERE file_id=?',(file_id,))
                    else:c.execute('UPDATE fusion_photo_state SET hidden=? WHERE file_id=?',(int(value),file_id))
        self.changed()
        return sum(len(ids) for ids in chosen.values())

    def revision_stamp(self, libraries=None):
        values={}
        for lib in self.config['libraries'] if libraries is None else libraries:
            path=Path(lib['database'])
            try: identity=path.stat()
            except FileNotFoundError:continue
            with self.db(lib['id']) as c:
                revision=c.execute('SELECT value FROM fusion_catalog_revision WHERE id=1').fetchone()[0]
            values[lib['id']]=[str(path),identity.st_dev,identity.st_ino,revision]
        return hashlib.sha256(json.dumps([self.setting('catalog_changed'),values],sort_keys=True).encode()).hexdigest()

    def mutate_photo(self,photos,field,value):
        if field not in ('is_favorite','comments'):raise ValueError('不支持的照片操作')
        by_lib={}
        for p in photos:by_lib.setdefault(p['library'],[]).append(p['id'])
        for lib,ids in by_lib.items():
            with self.db(lib,True) as c:c.executemany('UPDATE afiles SET '+field+'=? WHERE id=?',[(value,i) for i in ids])
        self.changed()

    def changed(self):
        self.setting('catalog_changed',time.time_ns())

    def sync(self,user_id,feed,items,cursor=None,page_size=1000,*,snapshot=None,cached_total=None):
        # Durable keyset feed; changes and permission removals get tombstones.
        with self.state() as c:
            if items is not None:
                old={r['entity']:r for r in c.execute('SELECT * FROM feed_rows WHERE user_id=? AND feed=?',(user_id,feed))}
                stamp=max(int(time.time()*1000),max((r['changed'] for r in old.values()),default=0)+1)
                current=set()
                for item in items:
                    entity=str(item['id']);current.add(entity);data=json.dumps(item,sort_keys=True,separators=(',',':'))
                    prev=old.get(entity)
                    if not prev or prev['data']!=data or prev['deleted']:
                        c.execute('INSERT OR REPLACE INTO feed_rows VALUES (?,?,?,?,?,0)',(user_id,feed,entity,data,stamp))
                for entity,prev in old.items():
                    if entity not in current and not prev['deleted']:c.execute('UPDATE feed_rows SET changed=?,deleted=1 WHERE user_id=? AND feed=? AND entity=?',(stamp,user_id,feed,entity))
                total=len(current)
                if snapshot is not None:
                    c.execute('INSERT OR REPLACE INTO photo_feed_snapshots VALUES(?,?,?)',(user_id,snapshot,total))
                elif feed=='photos':
                    c.execute('DELETE FROM photo_feed_snapshots WHERE user_id=?',(user_id,))
            else:
                if type(cached_total) is not int or cached_total<0:raise ValueError('同步快照无效')
                total=cached_total
            after=(0,'')
            if cursor:
                try:
                    raw=json.loads(base64.urlsafe_b64decode(cursor+'='*(-len(cursor)%4)));assert raw['u']==user_id and raw['f']==feed
                    after=(int(raw['t']),str(raw['id']))
                except Exception:raise ValueError('同步游标无效，请重新同步')
            rows=list(c.execute('SELECT * FROM feed_rows WHERE user_id=? AND feed=? AND (changed>? OR (changed=? AND entity>?)) ORDER BY changed,entity LIMIT ?', (user_id,feed,after[0],after[0],after[1],page_size)))
            next_cursor=None
            if rows:
                last=rows[-1];next_cursor=base64.urlsafe_b64encode(json.dumps(dict(u=user_id,f=feed,t=last['changed'],id=last['entity'])).encode()).decode().rstrip('=')
            answer=[]
            for row in rows:
                if not row['deleted']:
                    item=json.loads(row['data']);item['last_modified']=row['changed'];answer.append(item)
            response=dict(v=1,items=answer,tombstones=[r['entity'] for r in rows if r['deleted']],next_cursor=next_cursor,server_time=now_iso())
            if not cursor:response['total']=total
            return response

    def sync_counts(self,grant):
        """One request, one grant, one pass over the originals. Never cache across requests."""
        import fusion_events, fusion_people, fusion_scenes
        photos=self.photos(grant,True)
        # The photo feed includes hidden and trashed entries for reconciliation.
        # Every collection uses just the rows a normal photos(grant) call exposes.
        visible=[p for p in photos if not p['hidden'] and not p['trashed']]
        return dict(photos=len(photos),
                    persons=len(fusion_people.People(self,grant,photos=visible).people),
                    user_albums=len(self.albums(grant,photos=visible)),
                    auto_albums=len(fusion_events.events(self,grant,photos=visible)),
                    thing_albums=len(fusion_scenes.albums(self,grant,photos=visible)),
                    place_albums=len(self.places(grant,photos=visible)),
                    tags=len(self.tags(grant,photos=visible)),
                    server_time=now_iso())

    def sync_photo_page(self,grant,user_id,cursor=None,page_size=1000):
        # Authorization happens in the middleware on every request. A snapshot
        # never substitutes for that check; it is scoped to this exact account,
        # grant revision, library selection and computer timezone.
        def fingerprint():
            return hashlib.sha256(json.dumps(['photo-v2-media-type',self.revision_stamp(self.libraries(grant)),
                self.config['currentLibrary'],grant,str(self.capture_zone)],
                sort_keys=True,separators=(',',':')).encode()).hexdigest()
        # Serialize first materialization so simultaneous requests cannot each
        # rebuild the same 3006-row feed. SQLite still owns durable transactions.
        with PHOTO_FEED_LOCK:
            before=fingerprint()
            with self.state() as c:
                saved=c.execute('SELECT fingerprint,total FROM photo_feed_snapshots WHERE user_id=?',(user_id,)).fetchone()
            if saved and saved['fingerprint']==before:
                return self.sync(user_id,'photos',None,cursor,page_size,cached_total=saved['total'])
            items=self.sync_photos(grant,user_id)
            if fingerprint()!=before:
                # Never mark a mixed catalog snapshot complete. The normal 503
                # recovery path retries without changing the phone's cursor.
                raise sqlite3.OperationalError('catalog changed while preparing photo feed')
            return self.sync(user_id,'photos',items,cursor,page_size,snapshot=before)

    def sync_photo(self,p,user_id):
        from fusion_capture_time import describe,day_key
        return dict(id=p['uuid'],image_hash=p['image_hash'],owner_id=user_id,timestamp=p['taken_date']*1000 if p['taken_date'] is not None else None,added_on=(p['created_at'] or 0)*1000,type=self.grid_type(p),video_length_ms=p['duration'],rating=1 if p['is_favorite'] else 0,is_favorite=bool(p['is_favorite']),hidden=p['hidden'],in_trashcan=p['trashed'],removed=False,is_public=False,aspect_ratio=(p['width'] or 1)/(p['height'] or 1),latitude=p['gps_latitude'],longitude=p['gps_longitude'],search_location=p['geo_name'] or '',dominant_color=None,fusion_revision=p['version'],file_name=p['name'],fusion_bucket_day=day_key(p['taken_date'],self.capture_zone),fusion_capture_time=describe(p,self.capture_zone))

    def sync_photos(self,grant,user_id):
        return [self.sync_photo(p,user_id) for p in self.photos(grant,True)]

    def thumbnail(self,p):
        with self.db(p['library']) as c:
            row=c.execute('SELECT * FROM athumbs WHERE file_id=?',(p['id'],)).fetchone()
            if row and row['thumb_data']:return bytes(row['thumb_data'])
            if row and row['thumb_key']:
                key=row['thumb_key'];base=Path(self.config['cachePath'])/p['library']/str(p['album_id'])/key[:2]
                for ext in ('jpg','webp','png'):
                    f=base/(key+'.'+ext)
                    if f.is_file():return f.read_bytes()
        if self.config.get('nativeBridge'):
            from fusion_media_jobs import preview
            return preview(self,p)
        from PIL import Image, ImageOps
        if p['file_type']==VIDEO:
            import subprocess
            output=subprocess.run([self.config['ffmpeg'],'-v','error','-ss','0','-i',p['path'],'-frames:v','1','-vf','scale=640:640:force_original_aspect_ratio=decrease','-f','image2pipe','-vcodec','mjpeg','-'],capture_output=True,timeout=25,creationflags=0x08000000 if os.name=='nt' else 0)
            if output.returncode or not output.stdout:raise ValueError('视频缩略图暂未生成')
            return output.stdout
        output=io.BytesIO()
        with Image.open(p['path']) as image:
            image=ImageOps.exif_transpose(image).convert('RGB');image.thumbnail((1600,1600));image.save(output,format='JPEG',quality=88)
        return output.getvalue()

    def import_uploads(self,library_id):
        library=next(x for x in self.config['libraries'] if x['id']==library_id)
        root=Path(library['uploadPath'])
        if not root.is_dir():return []
        from PIL import Image
        created=[]
        with self.db(library_id,True) as c:
            matches=[r for r in c.execute('SELECT id,path FROM albums') if root.resolve().is_relative_to(Path(r['path']).resolve())]
            album=max(matches,key=lambda r:len(r['path'])) if matches else None
            if not album:raise ValueError('上传目录尚未在电脑图库中建立')
            for path in root.rglob('*'):
                if not path.is_file():continue
                if not path.resolve().is_relative_to(root.resolve()):continue
                ext=path.suffix.lower();kind=media_kind(path)
                if not kind:continue
                folder=c.execute('SELECT id FROM afolders WHERE album_id=? AND path=?',(album[0],str(path.parent))).fetchone()
                stamp=int(time.time())
                if not folder:
                    folder_id=c.execute('INSERT INTO afolders(album_id,name,path,created_at,modified_at,is_favorite,is_excluded_from_search,has_subfolders) VALUES (?,?,?,?,?,0,0,0)',(album[0],path.parent.name,str(path.parent),stamp,stamp)).lastrowid
                else:folder_id=folder[0]
                existing=c.execute('SELECT id,file_type,width,height,duration,taken_date FROM afiles WHERE folder_id=? AND name=?',(folder_id,path.name)).fetchone()
                if existing:
                    # Repair old bridge uploads which stored videos as RAW. Keep identity and metadata.
                    if kind==VIDEO:c.execute('UPDATE afiles SET file_type=? WHERE id=? AND file_type<>?',(VIDEO,existing[0],VIDEO))
                    if kind==VIDEO and any(existing[key] is None for key in ('width','height','duration')):
                        for key,value in video_metadata(path,self.config['ffmpeg']).items():
                            c.execute('UPDATE afiles SET '+key+'=COALESCE('+key+',?) WHERE id=?',(value,existing[0]))
                    self.remember_hash(library_id,existing[0],path)
                    continue
                width=height=None;taken=None;exif_date=None
                try:
                    with Image.open(path) as im:
                        width,height=im.size;exif_date=im.getexif().get(36867)
                        if exif_date:taken=int(dt.datetime.strptime(exif_date,'%Y:%m:%d %H:%M:%S').timestamp())
                except Exception:pass
                stat=path.stat()
                inserted=c.execute('INSERT INTO afiles(folder_id,name,size,file_type,format_label,created_at,modified_at,taken_date,width,height,is_favorite,has_tags,rotate,e_date_time,e_orientation) VALUES (?,?,?,?,?,?,?,?,?,?,0,0,0,?,1)',(folder_id,path.name,stat.st_size,kind,ext.lstrip('.').upper(),int(stat.st_ctime),int(stat.st_mtime),taken,width,height,exif_date))
                if kind==VIDEO:
                    for key,value in video_metadata(path,self.config['ffmpeg']).items():
                        c.execute('UPDATE afiles SET '+key+'=? WHERE id=?',(value,inserted.lastrowid))
                self.remember_hash(library_id,inserted.lastrowid,path)
                created.append(inserted.lastrowid)
            c.execute('UPDATE albums SET total=(SELECT COUNT(*) FROM afiles a JOIN afolders f ON a.folder_id=f.id WHERE f.album_id=?),indexed=(SELECT COUNT(*) FROM afiles a JOIN afolders f ON a.folder_id=f.id WHERE f.album_id=?) WHERE id=?',(album[0],album[0],album[0]))
        self.changed()
        return created

    def remember_hash(self,library,file_id,path):
        stat=path.stat()
        with self.state() as c:
            old=c.execute('SELECT size,mtime FROM content_hashes WHERE library=? AND file_id=?',(library,file_id)).fetchone()
            if old and (old['size'],old['mtime'])==(stat.st_size,int(stat.st_mtime)):return
        with path.open('rb') as source:md5=hashlib.file_digest(source,'md5').hexdigest()
        with self.state() as c:c.execute('INSERT OR REPLACE INTO content_hashes VALUES (?,?,?,?,?)',(library,file_id,md5,stat.st_size,int(stat.st_mtime)))
        self.changed()

