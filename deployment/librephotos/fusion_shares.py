"""Native-catalog sharing authorization, adapted from MIT LibrePhotos sharing.

Pinned sources: api/models/photo_share.py, album_user_share.py and
api/views/public_photos.py at 3735817d309579eb17cd2051f8c353197f62857c.
Revocable random slugs and default-private metadata are retained. Only sharing
references/receipts are stored here; original PF photos/albums stay authoritative.
"""
import datetime as dt
import hashlib
import hmac
import json
from pathlib import Path
import re
import secrets
import time
import uuid
from fusion_catalog import iso
from fusion_file_plan import FileOperationError
from fusion_permissions import permit
from fusion_smart import _cursor, _read_cursor, _digest

FLAGS=('can_download','share_location','share_camera_info','share_timestamps','share_captions','share_faces')
OPTION_KEYS={'mode','recipient_id','title','expires_at','password',*FLAGS}

def conflict(message='分享或原图库已变化，请刷新预览后重试'):
    raise FileOperationError('fusion_share_changed',message,409)

def numeric(value):
    if type(value) is not int or not 1<=value<=9007199254740991:raise ValueError('分享账号或相册编号无效')
    return value

def identifier(value):
    if not isinstance(value,str) or not re.fullmatch('[a-f0-9]{32}',value):raise PermissionError('分享不存在或无权访问')
    return value

def expiry(value):
    if value is None:return None
    if not isinstance(value,str) or len(value)>40:raise ValueError('分享过期时间无效')
    try:
        parsed=dt.datetime.fromisoformat(value.replace('Z','+00:00'))
        if parsed.tzinfo is None:raise ValueError()
        result=int(parsed.timestamp())
        if not 0<result<4102444800:raise ValueError()
        return result
    except (ValueError,OverflowError):raise ValueError('分享时间必须包含时区') from None

def public_account(user_id):
    from django.contrib.auth import get_user_model
    user=get_user_model().objects.filter(id=user_id,is_active=True).first()
    return dict(id=user.id,username=user.username,first_name='',last_name='') if user else None

class Sharing:
    def __init__(self,cat,account_lookup=public_account):
        self.cat=cat;self.account_lookup=account_lookup
        with cat.state() as c:
            c.execute('PRAGMA foreign_keys=ON')
            c.executescript(Path(__file__).with_name('fusion_shares.sql').read_text(encoding='utf-8'))

    def account(self,user_id):
        grant=self.cat.grant(numeric(user_id));user=self.account_lookup(user_id)
        if not grant or not grant['enabled'] or not user:raise PermissionError('分享账号已停用或不存在')
        return grant,user

    def authority(self,user_id,desktop,library=None,creating=False):
        if desktop:
            if library is None:library=self.cat.config['currentLibrary']
            if library not in {v['id'] for v in self.cat.config['libraries']}:raise PermissionError('分享的原图库已移除')
            if creating and library!=self.cat.config['currentLibrary']:raise PermissionError('请在电脑切换到分享的原图库后重新预览')
            return dict(libraries=json.dumps([library]))
        grant,_=self.account(user_id)
        if creating:permit(grant,'share')
        if library is not None and library not in json.loads(grant['libraries']):raise PermissionError('分享的原图库已不再授权')
        return grant

    def options(self,body,user_id):
        if body.get('mode') not in ('link','account'):raise ValueError('请选择链接或手机账号分享')
        mode=body['mode'];recipient=None
        if mode=='account':
            recipient=numeric(body.get('recipient_id'))
            if recipient==user_id:raise ValueError('请选择另一个手机账号')
            self.account(recipient)
        elif body.get('recipient_id') is not None:raise ValueError('链接分享不需要指定账号')
        title=body.get('title','')
        if not isinstance(title,str) or len(title)>150 or any(ord(c)<32 for c in title):raise ValueError('分享标题最多 150 个字')
        password=body.get('password','')
        if not isinstance(password,str) or len(password)>128:raise ValueError('分享密码最多 128 个字符')
        if mode=='account' and password:raise ValueError('账号分享使用手机账号密码，无需另设链接密码')
        until=expiry(body['expires_at']) if 'expires_at' in body else int(time.time())+7*86400
        if until is not None and until<=int(time.time()):raise ValueError('请选择将来的过期时间')
        result=dict(mode=mode,recipient_id=recipient,title=title.strip(),expires_at=until,password=password)
        for key in FLAGS:
            value=body.get(key,False)
            if type(value) is not bool:raise ValueError('分享内容选项无效')
            result[key]=value
        return result

    def selection(self,body,user_id,desktop):
        grant=self.authority(user_id,desktop,creating=True)
        album=body.get('album_id');keys=body.get('photos')
        if (album is not None)==(keys is not None):raise ValueError('请选择照片或一个原生相册')
        selected=None
        if album is not None:
            numeric(album)
            with self.cat.state() as c:row=c.execute("SELECT * FROM ids WHERE id=? AND kind IN ('album','root')",(album,)).fetchone()
            if not row:raise PermissionError('原生相册不存在或无权访问')
            library=row['library'];self.authority(user_id,desktop,library,True)
            with self.cat.db(library) as c:
                table='albums' if row['kind']=='root' else 'acollections'
                native=c.execute('SELECT name FROM '+table+' WHERE id=?',(row['local_id'],)).fetchone()
                identity=c.execute('SELECT token FROM fusion_album_incarnations WHERE kind=? AND local_id=?',(row['kind'],row['local_id'])).fetchone()
                if not native or not identity:raise PermissionError('原生相册已移除')
                if row['kind']=='root':members={r[0] for r in c.execute('SELECT a.id FROM afiles a JOIN afolders f ON f.id=a.folder_id WHERE f.album_id=?',(row['local_id'],))}
                else:members={r[0] for r in c.execute('SELECT file_id FROM acollections_files WHERE collection_id=?',(row['local_id'],))}
            source=dict(source='album',library=library,album_kind=row['kind'],album_id=row['local_id'],album_incarnation=identity[0],source_title=native[0])
            selected=[p for p in self.cat.photos(grant,library_id=library) if p['id'] in members and not p['folder_search_excluded']]
        else:
            if not isinstance(keys,list) or not 1<=len(keys)<=500 or any(not isinstance(k,str) or not 1<=len(k)<=128 for k in keys):raise ValueError('每次请选择 1 至 500 张照片')
            if len(set(keys))!=len(keys):raise ValueError('分享选择包含重复照片')
            lookup={key:p for p in self.cat.photos(grant) if not p['folder_search_excluded'] for key in (p['uuid'],p['image_hash'])}
            if any(k not in lookup for k in keys):raise PermissionError('所选照片已隐藏、移除或未授权')
            selected=[lookup[k] for k in keys]
            if len({p['uuid'] for p in selected})!=len(selected):raise ValueError('分享选择包含重复照片')
            libraries={p['library'] for p in selected}
            if len(libraries)!=1:raise ValueError('请分别分享不同图库的照片')
            source=dict(source='photos',library=libraries.pop(),album_kind=None,album_id=None,album_incarnation=None,source_title=f'{len(selected)} 张照片')
        return source,self.identities(selected,source['library'])

    def identities(self,photos,library):
        with self.cat.db(library) as c:identities=dict(c.execute('SELECT file_id,token FROM fusion_file_incarnations'))
        for p in photos:
            if p['id'] not in identities:conflict()
            p['incarnation']=identities[p['id']]
        return photos

    def stamp(self,source,photos):
        return _digest([source,sorted((p['id'],p['incarnation'],p['version']) for p in photos)])

    def preview(self,body,user_id,desktop):
        if not isinstance(body,dict) or set(body)-OPTION_KEYS-{'photos','album_id'}:raise ValueError('分享预览包含不支持的字段')
        options=self.options(body,user_id);source,photos=self.selection(body,user_id,desktop)
        scope=_digest([user_id,desktop,self.authority(user_id,desktop,source['library'],True)])
        fingerprint=self.fingerprint(body)
        token=_cursor(self.cat,dict(kind='share_preview',scope=scope,as_of=int(time.time()),fingerprint=fingerprint,stamp=self.stamp(source,photos)))
        return dict(preview_token=token,title=options['title'] or source['source_title'],photo_count=len(photos),dynamic=source['source']=='album',photos=[self.cat.pig(p,user_id) for p in photos[:5]])

    def fingerprint(self,body):
        # Do not persist a raw or dictionary-testable password in a receipt.
        data=json.dumps({k:v for k,v in body.items() if k not in ('operation_id','preview_token')},sort_keys=True,separators=(',',':')).encode()
        return hmac.new(self.cat.config['secret'].encode(),data,hashlib.sha256).hexdigest()

    def create(self,body,user_id,desktop):
        if not isinstance(body,dict) or set(body)-OPTION_KEYS-{'photos','album_id','operation_id','preview_token'}:raise ValueError('分享包含不支持的字段')
        operation=body.get('operation_id')
        if not isinstance(operation,str) or not re.fullmatch('[A-Za-z0-9_.:-]{20,128}',operation):raise ValueError('分享操作编号无效')
        fingerprint=self.fingerprint(body)
        with self.cat.state() as c:saved=c.execute('SELECT * FROM share_operations WHERE user_id=? AND operation_id=?',(user_id,operation)).fetchone()
        if saved:
            if saved['fingerprint']!=fingerprint:conflict('同一分享操作编号不能用于不同内容')
            return self.get(saved['share_id'],user_id,desktop)
        options=self.options(body,user_id);source,photos=self.selection(body,user_id,desktop)
        library=source['library']
        with self.cat.state() as state:
            state.execute('BEGIN IMMEDIATE')
            saved=state.execute('SELECT * FROM share_operations WHERE user_id=? AND operation_id=?',(user_id,operation)).fetchone()
            if saved:
                if saved['fingerprint']!=fingerprint:conflict('同一分享操作编号不能用于不同内容')
                return self.get(saved['share_id'],user_id,desktop)
            # Lock native metadata while checking the preview and committing its
            # authorization references. Never write original/native photo data.
            with self.cat.db(library,True) as native:
                native.execute('BEGIN IMMEDIATE')
                source,photos=self.selection(body,user_id,desktop)
                scope=_digest([user_id,desktop,self.authority(user_id,desktop,library,True)])
                previous=_read_cursor(self.cat,body.get('preview_token'),'share_preview',scope)
                if previous.get('fingerprint')!=fingerprint or previous.get('stamp')!=self.stamp(source,photos):conflict()
                password=options.pop('password');password_hash=''
                if password:
                    from django.contrib.auth.hashers import make_password
                    password_hash=make_password(password)
                now=int(time.time());share_id=uuid.uuid4().hex
                row={k:v for k,v in source.items() if k!='source_title'}
                row.update(options,id=share_id,owner_id=user_id,desktop_owner=int(desktop),title=options['title'] or source['source_title'],slug=secrets.token_urlsafe(24),nonce=secrets.token_hex(32),enabled=1,revision=1,password_hash=password_hash,created_at=now,updated_at=now)
                columns=list(row);state.execute('INSERT INTO shares('+','.join(columns)+') VALUES('+','.join('?' for _ in columns)+')',[row[k] for k in columns])
                if source['source']=='photos':state.executemany('INSERT INTO share_members VALUES(?,?,?)',[(share_id,p['id'],p['incarnation']) for p in photos])
                state.execute('INSERT INTO share_operations VALUES(?,?,?,?)',(user_id,operation,fingerprint,share_id))
        self.cat.changed()
        return self.get(share_id,user_id,desktop)

    def row(self,share_id):
        identifier(share_id)
        with self.cat.state() as c:row=c.execute('SELECT * FROM shares WHERE id=?',(share_id,)).fetchone()
        if not row:raise PermissionError('分享不存在或无权访问')
        return dict(row)

    def own(self,row,user_id,desktop):
        if desktop:
            if row['library']!=self.cat.config['currentLibrary']:raise PermissionError('请在电脑切换到此分享的原图库')
        elif row['owner_id']!=user_id:raise PermissionError('只有分享创建者可以管理此分享')

    def source_photos(self,row):
        grant=self.source_authority(row)
        if row['source']=='album':
            with self.cat.db(row['library']) as c:
                identity=c.execute('SELECT token FROM fusion_album_incarnations WHERE kind=? AND local_id=?',(row['album_kind'],row['album_id'])).fetchone()
                if not identity or identity[0]!=row['album_incarnation']:raise PermissionError('原生相册已移除或被替换')
                if row['album_kind']=='root':members={r[0] for r in c.execute('SELECT a.id FROM afiles a JOIN afolders f ON f.id=a.folder_id WHERE f.album_id=?',(row['album_id'],))}
                else:members={r[0] for r in c.execute('SELECT file_id FROM acollections_files WHERE collection_id=?',(row['album_id'],))}
            photos=self.identities([p for p in self.cat.photos(grant,library_id=row['library']) if p['id'] in members and not p['folder_search_excluded']],row['library'])
        else:
            with self.cat.state() as c:members=dict(c.execute('SELECT file_id,incarnation FROM share_members WHERE share_id=?',(row['id'],)))
            photos=self.identities([p for p in self.cat.photos(grant,library_id=row['library']) if p['id'] in members and not p['folder_search_excluded']],row['library'])
            photos=[p for p in photos if members[p['id']]==p['incarnation']]
        return photos

    def source_authority(self,row):
        return self.authority(row['owner_id'],bool(row['desktop_owner']),row['library'],not bool(row['desktop_owner']))

    def status(self,row):
        if not row['enabled'] or not row['slug']:return 'revoked',[]
        if row['expires_at'] is not None and row['expires_at']<=int(time.time()):return 'expired',[]
        try:
            if row['mode']=='account':self.account(row['recipient_id'])
            return 'active',self.source_photos(row)
        except (PermissionError,ValueError):return 'unavailable',[]

    def wire(self,row):
        status,photos=self.status(row)
        owner=self.account_lookup(row['owner_id']) if not row['desktop_owner'] else dict(id=row['owner_id'],username='Photo Fusion',first_name='',last_name='')
        recipient=self.account_lookup(row['recipient_id']) if row['recipient_id'] else None
        return dict(id=row['id'],revision=str(row['revision']),mode=row['mode'],owner=owner or dict(id=row['owner_id'],username='已停用账号',first_name='',last_name=''),recipient=recipient,title=row['title'],status=status,photo_count=len(photos),dynamic=row['source']=='album',expires_at=iso(row['expires_at']),password_required=bool(row['password_hash']),path='/s/'+row['slug'] if status=='active' else None,created_at=iso(row['created_at']),updated_at=iso(row['updated_at']),**{key:bool(row[key]) for key in FLAGS})

    def get(self,share_id,user_id,desktop=False):
        row=self.row(share_id);self.own(row,user_id,desktop);return self.wire(row)

    def listing(self,user_id,desktop=False,tab='by_me'):
        if tab not in ('by_me','with_me'):raise ValueError('分享分类无效')
        with self.cat.state() as c:
            if tab=='with_me':rows=c.execute("SELECT * FROM shares WHERE recipient_id=? AND mode='account' ORDER BY created_at DESC,id",(user_id,)).fetchall()
            elif desktop:rows=c.execute('SELECT * FROM shares WHERE library=? ORDER BY created_at DESC,id',(self.cat.config['currentLibrary'],)).fetchall()
            else:rows=c.execute('SELECT * FROM shares WHERE owner_id=? ORDER BY created_at DESC,id',(user_id,)).fetchall()
        values=[self.wire(dict(row)) for row in rows]
        return [v for v in values if tab!='with_me' or v['status']=='active']

    def public(self,slug):
        if not self.cat.config.get('enabled') or not isinstance(slug,str) or not re.fullmatch('[A-Za-z0-9_-]{32}',slug):raise PermissionError('分享已关闭、过期或不存在')
        with self.cat.state() as c:row=c.execute('SELECT * FROM shares WHERE slug=?',(slug,)).fetchone()
        if not row:raise PermissionError('分享已关闭、过期或不存在')
        row=dict(row);status,photos=self.status(row)
        if status!='active':raise PermissionError('分享已关闭、过期或不存在')
        return row,photos

    def photo_key(self,row,photo):
        value=f"{row['library']}/{photo['id']}/{photo['incarnation']}".encode()
        return hmac.new(bytes.fromhex(row['nonce']),value,hashlib.sha256).hexdigest()
