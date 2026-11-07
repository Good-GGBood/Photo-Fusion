"""Atomic share management. Does not change native media, albums or grants."""
import secrets
import time
from fusion_shares import FLAGS, OPTION_KEYS, conflict, expiry, numeric
from fusion_permissions import permit

def change(sharing,share_id,user_id,desktop,body):
    if not isinstance(body,dict) or set(body)-OPTION_KEYS-{'action','revision','operation_id'}:raise ValueError('分享修改包含不支持的字段')
    action=body.get('action','update')
    if action not in ('update','revoke','rotate'):raise ValueError('不支持此分享操作')
    revision=body.get('revision');operation=body.get('operation_id')
    import re
    if not isinstance(revision,str) or not re.fullmatch('[1-9][0-9]{0,15}',revision):raise ValueError('分享版本无效，请刷新')
    if not isinstance(operation,str) or not re.fullmatch('[A-Za-z0-9_.:-]{20,128}',operation):raise ValueError('分享操作编号无效')
    fingerprint=sharing.fingerprint(dict(body,share_id=share_id,operation='share-change'))
    cat=sharing.cat
    with cat.state() as state:
        state.execute('BEGIN IMMEDIATE')
        row=sharing.row(share_id);sharing.own(row,user_id,desktop)
        saved=state.execute('SELECT * FROM share_operations WHERE user_id=? AND operation_id=?',(user_id,operation)).fetchone()
        if saved:
            if saved['fingerprint']!=fingerprint or saved['share_id']!=share_id:conflict('同一分享操作编号不能用于不同内容')
            return sharing.wire(row)
        if str(row['revision'])!=revision:conflict()
        # Withdrawing one's own share remains possible after the desktop has
        # removed creation rights or the source library is no longer accessible.
        if action!='revoke':sharing.authority(user_id,desktop,row['library'],True)
        changed={}
        if action=='revoke':
            if set(body)-{'action','revision','operation_id'}:raise ValueError('撤销操作不接受其他修改')
            changed.update(enabled=0,slug=None)
        else:
            for key in FLAGS:
                if key in body:
                    if type(body[key]) is not bool:raise ValueError('分享内容选项无效')
                    changed[key]=int(body[key])
            if 'title' in body:
                value=body['title']
                if not isinstance(value,str) or not value.strip() or len(value)>150 or any(ord(c)<32 for c in value):raise ValueError('分享标题应为 1 至 150 个字')
                changed['title']=value.strip()
            if 'expires_at' in body:changed['expires_at']=expiry(body['expires_at'])
            mode=body.get('mode',row['mode'])
            if mode not in ('link','account'):raise ValueError('分享类型无效')
            if 'mode' in body:changed['mode']=mode
            recipient=body.get('recipient_id',row['recipient_id']) if mode=='account' else None
            if mode=='account':
                numeric(recipient)
                if recipient==user_id:raise ValueError('请选择另一个手机账号')
                sharing.account(recipient)
            elif body.get('recipient_id') is not None:raise ValueError('链接分享不需要指定账号')
            changed['recipient_id']=recipient
            if 'password' in body:
                value=body['password']
                if not isinstance(value,str) or len(value)>128:raise ValueError('分享密码最多 128 个字符')
                if value and mode=='account':raise ValueError('账号分享使用手机账号密码')
                from django.contrib.auth.hashers import make_password
                changed['password_hash']=make_password(value) if value else ''
            if mode=='account':changed['password_hash']=''
            if action=='rotate' or mode!=row['mode'] or recipient!=row['recipient_id']:
                changed.update(slug=secrets.token_urlsafe(24),nonce=secrets.token_hex(32),enabled=1)
            if action=='update' and not row['enabled']:raise ValueError('分享已撤销；需要继续分享时请生成新链接')
        changed.update(revision=row['revision']+1,updated_at=int(time.time()))
        state.execute('UPDATE shares SET '+','.join(key+'=?' for key in changed)+' WHERE id=?',(*changed.values(),share_id))
        state.execute('INSERT INTO share_operations VALUES(?,?,?,?)',(user_id,operation,fingerprint,share_id))
    cat.changed()
    return sharing.get(share_id,user_id,desktop)
