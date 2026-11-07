"""Share-scoped HTTP; never widen the ordinary catalog grant for a recipient."""
import hmac
import json
from pathlib import Path
import re
import secrets
from django.http import HttpResponse, JsonResponse
from django.core import signing
from fusion_shares import Sharing
from fusion_share_changes import change
from fusion_share_views import list_page,photos_page,info
from fusion_permissions import permit

def nocache(response):
    response['Cache-Control']='no-store, private'
    response['Referrer-Policy']='no-referrer'
    response['X-Content-Type-Options']='nosniff'
    response['Vary']='Cookie, Authorization'
    return response

def body(request):
    if len(request.body)>100000:raise ValueError('分享请求过大')
    try:value=json.loads(request.body or b'{}')
    except (ValueError,UnicodeError):raise ValueError('分享请求格式无效') from None
    if not isinstance(value,dict):raise ValueError('分享请求必须为对象')
    return value

def actor(request,cat):
    # Same desktop nonce/phone token policy as the ordinary compatibility API,
    # but no directory writes and no fallback to an unscoped LP cookie session.
    from fusion_host import desktop_request,owner_user,token_user
    if desktop_request(request,cat.config):return owner_user().id,True
    try:user,token=token_user(request)
    except Exception:return None
    if not user:return None
    if token.get('fusion_desktop') and user.username=='__photo_fusion_desktop__':
        return (user.id,True) if request.META.get('REMOTE_ADDR') in ('127.0.0.1','::1',cat.config.get('host')) else None
    grant=cat.grant(user.id)
    if not cat.config.get('enabled') or not grant or not grant['enabled'] or token.get('fusion_revision')!=grant['revision']:return None
    return user.id,False

def cookie_name(row):return 'pf_share_'+row['id']

def authorized(request,sharing,row):
    who=actor(request,sharing.cat)
    if who:
        uid,desktop=who
        if desktop or uid==row['owner_id'] or row['mode']=='account' and uid==row['recipient_id']:return 'user:'+str(uid)
    if row['mode']=='link' and not row['password_hash']:return 'guest'
    raw=request.COOKIES.get(cookie_name(row))
    if raw:
        try:
            value=signing.loads(raw,key=sharing.cat.config['secret'],salt='photo-fusion-share-view-v1',max_age=3600)
            if not isinstance(value,dict):return None
            if value.get('share')!=row['id'] or value.get('revision')!=row['revision'] or value.get('nonce')!=row['nonce']:return None
            uid=value.get('user')
            if row['mode']=='account':
                grant,_=sharing.account(uid)
                if uid!=row['recipient_id'] or value.get('grant_revision')!=grant['revision']:return None
            return 'cookie:'+str(uid or 'guest')
        except (signing.BadSignature,PermissionError,ValueError,TypeError):pass
    return None

def unlock(request,sharing,row):
    from rest_framework.throttling import SimpleRateThrottle
    class ShareUnlockThrottle(SimpleRateThrottle):
        rate='10/min'
        def get_cache_key(self,request,view):return 'pf_share_unlock:'+row['id']+':'+self.get_ident(request)
    throttle=ShareUnlockThrottle()
    if not throttle.allow_request(request,None):
        response=JsonResponse({'code':'share_unlock_throttled','detail':'尝试次数较多，请稍后重试'},status=429);response['Retry-After']=str(max(1,int(throttle.wait() or 60)));return nocache(response)
    data=body(request)
    if set(data)-{'password'}:raise ValueError('分享验证包含不支持的字段')
    uid=None;revision=None
    if row['mode']=='account':
        who=actor(request,sharing.cat)
        if not who or who[0]!=row['recipient_id']:raise PermissionError('请使用此分享指定的手机账号登录')
        grant,_=sharing.account(who[0]);uid=who[0];revision=grant['revision']
    elif row['password_hash']:
        password=data.get('password')
        if not isinstance(password,str) or len(password)>128:raise ValueError('请输入分享密码')
        from django.contrib.auth.hashers import check_password
        if not check_password(password,row['password_hash']):raise PermissionError('分享密码不正确')
    value=signing.dumps(dict(share=row['id'],revision=row['revision'],nonce=row['nonce'],user=uid,grant_revision=revision),key=sharing.cat.config['secret'],salt='photo-fusion-share-view-v1')
    response=JsonResponse({'status':True})
    response.set_cookie(cookie_name(row),value,max_age=3600,httponly=True,secure=request.is_secure(),samesite='Strict',path='/')
    return nocache(response)

def public(request,cat,path):
    page=re.fullmatch('/s/([A-Za-z0-9_-]{32})',path)
    if page:
        if request.method!='GET':return nocache(JsonResponse({'detail':'不支持此分享操作'},status=405))
        nonce=secrets.token_urlsafe(18);html=Path(__file__).with_name('fusion_share_page.html').read_text(encoding='utf-8').replace('__NONCE__',nonce)
        response=HttpResponse(html,content_type='text/html; charset=utf-8');response['Content-Security-Policy']=f"default-src 'self'; script-src 'nonce-{nonce}'; style-src 'unsafe-inline'; img-src 'self' blob:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
        return nocache(response)
    match=re.fullmatch('/api/public/fusion-shares/([A-Za-z0-9_-]{32})(?:/(photos|unlock|media/([a-f0-9]{64})/(thumbnail|preview|video|motion|download|motion-download|status)))?',path)
    if not match:raise PermissionError('分享不存在')
    sharing=Sharing(cat);row,photos=sharing.public(match[1]);action=match[2]
    if action=='unlock':
        if request.method!='POST':return nocache(JsonResponse({'detail':'不支持此分享操作'},status=405))
        return unlock(request,sharing,row)
    if request.method!='GET':return nocache(JsonResponse({'detail':'分享只允许查看'},status=405))
    principal=authorized(request,sharing,row)
    if not action and not principal:return nocache(JsonResponse(dict(locked=True,mode=row['mode'],requires_password=bool(row['password_hash']))))
    if not principal:return nocache(JsonResponse({'code':'fusion_share_locked','detail':'此分享需要密码或指定手机账号'},status=403))
    if not action:return nocache(JsonResponse(dict(locked=False,share=info(sharing,row,photos))))
    if action=='photos':return nocache(JsonResponse(photos_page(sharing,row,photos,principal,request.GET.get('cursor'),int(request.GET.get('page_size','100')))))
    photo=next((p for p in photos if hmac.compare_digest(sharing.photo_key(row,p),match[3])),None)
    if photo is None:raise PermissionError('照片已移除或不在此分享中')
    from fusion_share_media import media
    return nocache(media(request,sharing,row,photo,match[4]))

def management(request,cat,user_id,desktop,path):
    sharing=Sharing(cat)
    if path=='/api/fusion-shares/capabilities' and request.method=='GET':
        try:sharing.authority(user_id,desktop,creating=True);can_create=True
        except PermissionError:can_create=False
        return nocache(JsonResponse(dict(can_create=can_create,enabled=bool(cat.config.get('enabled')))))
    if path=='/api/fusion-shares/users' and request.method=='GET':
        sharing.authority(user_id,desktop,creating=True)
        values=[]
        for grant in cat.grants():
            if grant['user_id']==user_id or not grant['enabled']:continue
            value=sharing.account_lookup(grant['user_id'])
            if value:values.append(value)
        values.sort(key=lambda u:(u['username'],u['id']));page=max(1,int(request.GET.get('page','1')));size=100
        return nocache(JsonResponse(dict(results=values[(page-1)*size:page*size],count=len(values),next=f'/api/fusion-shares/users/?page={page+1}' if page*size<len(values) else None,previous=None)))
    if path=='/api/fusion-shares/preview' and request.method=='POST':return nocache(JsonResponse(sharing.preview(body(request),user_id,desktop)))
    retry=re.fullmatch('/api/fusion-shares/([a-f0-9]{32})/retry-media',path)
    if retry and request.method=='POST':
        row=sharing.row(retry[1]);sharing.own(row,user_id,desktop)
        sharing.authority(user_id,desktop,creating=True)
        from fusion_share_media_jobs import retry as retry_media
        return nocache(JsonResponse(dict(status=True,retried=retry_media(cat,row))))
    if path=='/api/fusion-shares':
        if request.method=='GET':return nocache(JsonResponse(list_page(sharing,user_id,desktop,request.GET.get('tab','by_me'),request.GET.get('cursor'),int(request.GET.get('page_size','30')))))
        if request.method=='POST':return nocache(JsonResponse(sharing.create(body(request),user_id,desktop)))
    match=re.fullmatch('/api/fusion-shares/([a-f0-9]{32})(/photos)?',path)
    if match:
        if match[2]:
            if request.method!='GET':return nocache(JsonResponse({'detail':'分享只允许查看'},status=405))
            row=sharing.row(match[1]);status,photos=sharing.status(row)
            if status!='active':raise PermissionError('分享已关闭、过期或不可用')
            if not desktop and user_id not in (row['owner_id'],row['recipient_id']):raise PermissionError('分享不存在或无权访问')
            return nocache(JsonResponse(photos_page(sharing,row,photos,'user:'+str(user_id),request.GET.get('cursor'),int(request.GET.get('page_size','100')))))
        if request.method=='GET':return nocache(JsonResponse(sharing.get(match[1],user_id,desktop)))
        if request.method=='PATCH':return nocache(JsonResponse(change(sharing,match[1],user_id,desktop,body(request))))
    return nocache(JsonResponse({'detail':'分享接口不存在或不支持此操作'},status=405))
