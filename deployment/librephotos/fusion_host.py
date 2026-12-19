"""Desktop-owned account setup and LibrePhotos-compatible Photo Fusion API.

Django password hashing and SimpleJWT are reused from the bundled MIT service.
No desktop password is required and no phone can call the desktop management API.
"""
import hmac
import json
import mimetypes
import os
from pathlib import Path
import re
import secrets
import sqlite3
import time
from django.http import HttpResponse, JsonResponse
from fusion_media import VIDEO
from fusion_catalog import Catalog, iso, now_iso
from fusion_mutations import permit, select_photos, tag_route
from fusion_conflicts import MetadataConflict, apply_metadata
from fusion_native import NativeUnavailable, call as native_call, search as native_search
import fusion_analysis
import fusion_search_settings
import fusion_file_worker
import fusion_file_routes
import fusion_photo_tags
import fusion_capture_time
import fusion_smart
import fusion_events
import fusion_scenes
import fusion_people
import fusion_upload_resume
import fusion_face_jobs
from fusion_file_plan import FileOperationError
from fusion_file_coord import FileOperationBusy, exclusive
from fusion_albums import create_album, edit_album

def config():
    path=os.environ.get('PHOTO_FUSION_HOST_CONFIG')
    return json.loads(Path(path).read_text(encoding='utf-8')) if path else None

def desktop_request(request,cfg):
    return bool(cfg and hmac.compare_digest(request.META.get('HTTP_X_PHOTO_FUSION_DESKTOP',''),cfg['secret']))

def owner_user():
    from django.contrib.auth import get_user_model
    user,created=get_user_model().objects.get_or_create(username='__photo_fusion_desktop__',defaults={'is_staff':True,'is_superuser':True,'email':''})
    if created:user.set_unusable_password();user.save(update_fields=['password'])
    return user

class DesktopAuthentication:
    def authenticate(self,request):
        raw=getattr(request,'_request',request)
        if getattr(raw,'_fusion_analysis_user',None):return raw._fusion_analysis_user,None
        cfg=config()
        if desktop_request(raw,cfg):return owner_user(),None
        return None
    def authenticate_header(self,request):return 'Bearer'

def body(request):
    try:return json.loads(request.body or b'{}')
    except Exception:raise ValueError('请求格式无效')

def page(request,items):
    n=max(1,int(request.GET.get('page','1')));size=max(1,min(1000,int(request.GET.get('page_size','100'))))
    query=request.GET.copy();query['page']=str(n+1)
    return dict(count=len(items),next=request.path+'?'+query.urlencode() if n*size<len(items) else None,previous=None,results=items[(n-1)*size:n*size])

def token_user(request):
    from rest_framework_simplejwt.authentication import JWTAuthentication
    auth=JWTAuthentication().authenticate(request)
    if auth:return auth
    return None,None

class DesktopCatalogMiddleware:
    def __init__(self,get_response):
        self.get_response=get_response
        # Keep the official checksum/publishing uploader, but stop its old LP
        # analysis chain from creating another set of models and photo indexes.
        if config():
            from api.views import upload
            if not getattr(upload,'_photo_fusion_chain_disabled',False):
                original=upload.enqueue_task_chain
                def enqueue(*args,**kwargs):
                    return None if config() else original(*args,**kwargs)
                upload.enqueue_task_chain=enqueue
                upload._photo_fusion_chain_disabled=True

    def __call__(self,request):
        response=self.run(request)
        if request.path.startswith(('/s/','/api/public/fusion-shares/','/api/fusion-shares')):
            from fusion_share_http import nocache
            return nocache(response)
        return response

    def run(self,request):
        cfg=config()
        if not cfg:return self.get_response(request)
        try:
            fusion_analysis.start(cfg)
            fusion_file_worker.start(cfg)
            return self.handle(request,cfg)
        except MetadataConflict as e:return JsonResponse({'errors':[{'code':'fusion_metadata_conflict','message':str(e)}],'conflicts':e.conflicts},status=409)
        except FileOperationError as e:return JsonResponse({'code':e.code,'detail':str(e),'context':e.context},status=e.status)
        except FileOperationBusy:return JsonResponse({'code':'file_operation_busy','detail':'图库正在扫描或整理文件，请稍后重试'},status=503)
        except PermissionError as e:return JsonResponse({'detail':str(e)},status=403)
        except NativeUnavailable as e:return JsonResponse({'detail':str(e)},status=503)
        except (ValueError,KeyError,TypeError) as e:return JsonResponse({'detail':str(e)},status=400)
        except sqlite3.IntegrityError:return JsonResponse({'detail':'名称已存在或图库关系发生变化，请刷新后重试'},status=409)
        except sqlite3.OperationalError:return JsonResponse({'detail':'电脑图库正在更新，请稍后重试'},status=503)

    def handle(self,request,cfg):
        path=request.path.rstrip('/');cat=Catalog(cfg);native=desktop_request(request,cfg);desktop=native
        if path.startswith('/api/healthz') or path in ('/api/imagetag','/api/auth/sso/config'):
            return self.get_response(request)
        if path=='/api/sitesettings' and request.method=='GET':
            response=self.get_response(request)
            if response.status_code!=200:return response
            if hasattr(response,'render'):response.render()
            value=json.loads(response.content);value['allow_registration']=False;value['photoFusionHost']=True
            return JsonResponse(value)
        if path=='/api/firsttimesetup':return JsonResponse({'isFirstTimeSetup':False,'photoFusionHost':True})
        if path=='/api/auth/token/obtain':return self.login(request,cat,cfg)
        if path=='/api/auth/token/refresh':return self.refresh(request,cat,cfg)
        if path.startswith(('/s/','/api/public/fusion-shares/')):
            from fusion_share_http import public
            return public(request,cat,path)
        user=owner_user() if desktop else None;token=None;grant=None
        if not desktop:
            try:user,token=token_user(request)
            except Exception:return JsonResponse({'detail':'登录已过期，请重新连接电脑'},status=401)
            if not user:return JsonResponse({'detail':'请使用电脑设置的手机账号登录'},status=401)
            # Internal owner cookies are for a local advanced client only.
            if token.get('fusion_desktop') and user.username=='__photo_fusion_desktop__':
                desktop=request.META.get('REMOTE_ADDR') in ('127.0.0.1','::1',cfg.get('host'))
                if not desktop:raise PermissionError('桌面管理连接仅限本机')
            else:
                grant=cat.grant(user.id)
                if not cfg.get('enabled') or not grant or not grant['enabled'] or token.get('fusion_revision')!=grant['revision']:
                    return JsonResponse({'detail':'手机访问已关闭或权限已更新，请重新连接'},status=401)
                target=next((lib for lib in cfg['libraries'] if lib['id']==grant['upload_library']),None)
                if not target:raise PermissionError('授权的上传图库不可用')
                scan=target['uploadView'];upload=str(Path(scan)/'originals')
                if user.scan_directory!=scan or user.upload_directory!=upload:
                    user.scan_directory=scan;user.upload_directory=upload;user.save(update_fields=['scan_directory','upload_directory'])
        if path=='/api/fusion-shares' or path.startswith('/api/fusion-shares/'):
            from fusion_share_http import management
            return management(request,cat,user.id,desktop,path)
        if path=='/api/smart-albums' or path.startswith('/api/smart-albums/'):
            return fusion_smart.handle(request,cat,grant,user.id,path)
        if path.startswith('/api/albums/auto/'):
            return fusion_events.handle(request,cat,grant,user.id,path)
        if path.startswith('/api/albums/thing/') or path=='/api/scenes/status':
            return fusion_scenes.handle(request,cat,grant,user.id,path)
        if path=='/api/scenes/refresh':
            if not desktop:raise PermissionError('场景分类任务由电脑统一管理')
            if request.method!='POST' or body(request):raise ValueError('不支持此场景任务操作')
            job=fusion_scenes.enqueue(cat,cfg['currentLibrary'],user.id)
            return JsonResponse(dict(status=True,job_id=job['job_id']))
        if path=='/api/persons' or path.startswith('/api/persons/') or path=='/api/faces' or path.startswith('/api/faces/') or path in ('/api/labelfaces','/api/deletefaces','/api/restore-faces','/api/restore-face-labels'):
            return fusion_people.handle(request,cat,grant,user.id,path,page)
        if path=='/api/photo-tags' or path.startswith('/api/photo-tags/'):
            return fusion_photo_tags.handle(request,cat,grant,user.id,path)
        if path=='/api/file-operations' or path.startswith('/api/file-operations/'):
            return fusion_file_routes.handle(request,cat,grant,user.id,desktop,path,body(request) if request.method=='POST' else {})
        if path.startswith('/api/fusion/'):
            if not native:raise PermissionError('请在 Photo Fusion 设置→手机连接中管理账号')
            return self.management(request,cat,cfg,user,path)
        allowed={library['id'] for library in cat.libraries(grant)}
        if path=='/api/fusion-media/repair':
            if not desktop:raise PermissionError('媒体修复由电脑端统一管理')
            if request.method!='POST' or body(request):raise ValueError('不支持此媒体修复操作')
            import fusion_media_jobs
            job=fusion_media_jobs.enqueue(cat,cfg['currentLibrary'],user.id)
            return JsonResponse(dict(status=True,job_id=job['job_id'] if job else ''))
        if path in ('/api/scanfaces','/api/trainfaces'):
            if not desktop:raise PermissionError('人物分析由电脑统一管理，请在智能图库的任务中开始；手机可查看和确认人物')
            if request.method not in ('GET','POST'):raise ValueError('不支持此人物分析操作')
            if body(request):raise ValueError('当前人物任务分析整个桌面图库，请在电脑选择图库后开始')
            job=fusion_face_jobs.enqueue(cat,cfg['currentLibrary'],user.id,cluster_only=path=='/api/trainfaces')
            return JsonResponse(dict(status=True,job_id=job['job_id']))
        if path in ('/api/fullscanphotos','/api/scanuploadedphotos','/api/scan-files','/api/scanfaces','/api/trainfaces','/api/clusterfaces','/api/classifymedia','/api/generateocr','/api/generate-captions'):
            return JsonResponse({'detail':'分析任务由 Photo Fusion 智能图库统一管理；可生成共享 AI 索引、更新人物或场景分类。OCR 与描述生成仍在接入。'},status=409 if desktop else 403)
        if path=='/api/scanphotos' and request.method=='POST':
            if not desktop:raise PermissionError('AI 索引由电脑端统一管理')
            native_call(cfg,'status')
            job=fusion_analysis.enqueue(cat,cfg['currentLibrary'],user.id)
            return JsonResponse(dict(status=True,job_id=job['job_id'] if job else '',job_ids=[job['job_id']] if job else []))
        if path=='/api/jobs' and request.method=='GET':
            from fusion_job_views import listing
            return JsonResponse(listing(request,cat,allowed,user))
        match=re.fullmatch(r'/api/jobs/(\d+)(/cancel)?',path)
        if match:
            if match[2] and request.method=='POST':
                if not desktop:raise PermissionError('仅电脑端可以取消共享分析任务')
                from fusion_job_views import detail,options
                options(request.GET)
                if not 0<int(match[1])<2**63:raise PermissionError('任务不存在或未授权')
                fusion_analysis.cancel(cat,int(match[1]),allowed,include_errors=False)
                return JsonResponse(dict(status=True,job=detail(request,cat,allowed,user,int(match[1]))))
            if request.method=='GET':
                from fusion_job_views import detail
                return JsonResponse(detail(request,cat,allowed,user,int(match[1])))
        if path=='/api/user' or path.startswith('/api/manage/user'):
            raise PermissionError('手机账号统一在 Photo Fusion 设置→手机连接中管理')
        if path==f'/api/user/{user.id}':
            if request.method=='PATCH':
                data=body(request)
                if set(data)-{'semantic_search_topk','fusion_search_min_similarity'}:raise PermissionError('账号、密码和目录统一在 Photo Fusion 设置→手机连接中管理')
                if len(data)>1:raise ValueError('请分别更新搜索设置')
                if 'semantic_search_topk' in data:
                    value=int(data['semantic_search_topk'])
                    if value not in (0,100,300):raise ValueError('搜索设置无效')
                    user.semantic_search_topk=value;user.save(update_fields=['semantic_search_topk'])
                if 'fusion_search_min_similarity' in data:
                    fusion_search_settings.set_for_user(cat,user.id,data['fusion_search_min_similarity'])
            return JsonResponse(self.profile(cat,cfg,user,grant,desktop))
        if path=='/api/auth/token/blacklist':
            try:
                from rest_framework_simplejwt.tokens import RefreshToken
                RefreshToken(body(request).get('refresh')).blacklist()
            except Exception:pass
            return JsonResponse({'status':True})
        if path.startswith('/media/'):
            return self.media(request,cat,grant)
        if path.startswith('/api/sync/'):
            return self.sync(request,cat,grant,user,path)
        if path=='/api/fusion-upload-resume' or path.startswith('/api/fusion-upload-resume/'):
            if desktop:raise PermissionError('请使用手机账号上传')
            permit(grant,'upload')
            return fusion_upload_resume.handle(request,cat,grant,user,path)
        if path in ('/api/upload','/api/upload/complete'):
            if desktop:raise PermissionError('请使用手机账号上传')
            permit(grant,'upload')
            return fusion_upload_resume.legacy(request,cat,grant,user,path,
                lambda:self.upload(request,cfg,cat,grant,user,path))
        time_match=re.fullmatch(r'/api/photos/([a-fA-F0-9-]{36})/capture-time',path)
        if time_match:
            if request.method=='GET':return JsonResponse(fusion_capture_time.describe(cat.photo(time_match[1],grant),cat.capture_zone))
            if request.method=='PATCH':return JsonResponse(fusion_capture_time.change(cat,grant,user.id,time_match[1],body(request)))
            raise FileOperationError('capture_time_method','拍摄时间仅支持读取和修改',405)
        # Every API below is sourced from Photo Fusion, not a second LP photo list.
        photos=cat.photos(grant,True)
        if path.startswith('/api/photosedit/') and request.method!='GET':
            permit(grant,'delete' if path in ('/api/photosedit/setdeleted','/api/photosedit/delete') else 'edit')
        if path.startswith('/api/albums/user/') and request.method!='GET':permit(grant,'edit')
        if path in ('/api/photosedit/hide','/api/photosedit/setdeleted') and request.method=='POST':
            data=body(request);field='hidden' if path.endswith('/hide') else 'trashed';key='hidden' if field=='hidden' else 'deleted'
            if type(data.get(key))!=bool:raise ValueError('状态必须是布尔值')
            chosen=select_photos(cat,grant,data);apply_metadata(cat,chosen,field,data[key],'fusion_preconditions' in data,data.get('fusion_preconditions'))
            return JsonResponse({'status':True,'count':len(chosen),'updated_hashes':[p['image_hash'] for p in chosen]})
        if path not in ('/api/photosedit/hide','/api/photosedit/setdeleted'):
            trash=request.GET.get('in_trashcan')=='true';hidden=request.GET.get('hidden')=='true'
            photos=[p for p in photos if p['trashed']==trash and (trash or p['hidden']==hidden)]
        response=tag_route(request,cat,grant,user,path)
        if response is not None:return response
        if request.GET.get('favorite')=='true':photos=[p for p in photos if p['is_favorite']]
        if request.GET.get('video')=='true':photos=[p for p in photos if p['file_type']==VIDEO]
        if request.GET.get('photo')=='true':photos=[p for p in photos if p['file_type']!=VIDEO]
        if request.GET.get('person'):
            value=request.GET['person']
            if not value.isdecimal() or len(value)>16 or not 0<int(value)<=9007199254740991:raise ValueError('人物编号无效')
            members={p['uuid'] for p in fusion_people.People(cat,grant).person_photos(int(value))}
            photos=[p for p in photos if p['uuid'] in members]
        if path=='/api/analysis/status':
            value=native_call(cfg,'status');eligible=[p for p in photos if p['file_type']!=VIDEO and not p['folder_search_excluded']]
            selected={(p['library'],p['id']) for p in eligible};indexed=0
            for lib in allowed:
                with cat.db(lib) as c:indexed+=sum((lib,row[0]) in selected for row in c.execute('SELECT id FROM afiles WHERE embeds IS NOT NULL'))
            return JsonResponse(dict(**value,indexed=indexed,total=len(eligible)))
        if path=='/api/locclust':return JsonResponse(cat.map_points(grant,photos),safe=False)
        if path=='/api/photos/map':
            return JsonResponse({'results':[dict(**cat.pig(p,user.id),latitude=p['gps_latitude'],longitude=p['gps_longitude']) for p in cat.map_photos(photos)]})
        if path=='/api/albums/place/list':
            return JsonResponse(page(request,[{k:v for k,v in a.items() if k!='items'} for a in cat.places(grant,photos)]))
        match=re.fullmatch(r'/api/albums/place/(\d+)',path)
        if match:
            wire=int(match[1]);cat.local_id('place',wire,grant)
            album=next((a for a in cat.places(grant,photos) if a['id']==wire),None)
            if not album:raise PermissionError('地点相册不存在或未授权')
            return JsonResponse({'results':dict(id=wire,title=album['title'],grouped_photos=cat.groups(album['items'],user.id))})
        if path=='/api/albums/date/list':return JsonResponse({'results':cat.groups(photos,user.id,True)})
        match=re.fullmatch(r'/api/albums/date/(\d+)',path)
        if match:
            group_id=int(match[1]);groups=cat.groups(photos,user.id)
            group=next((g for g in groups if g['id']==group_id),dict(id=group_id,items=[],incomplete=False,numberOfItems=0,date=None,location=''))
            selected=page(request,group['items']);group['items']=selected['results'];group['incomplete']=bool(selected['next'])
            return JsonResponse({'results':group})
        if path=='/api/photos/recentlyadded':return JsonResponse({'results':[cat.pig(p,user.id) for p in photos[:1000]],'date':now_iso()})
        if path=='/api/photos/searchlist':
            photos=[p for p in photos if not p['folder_search_excluded']]
            term=request.GET.get('search','').casefold().strip()
            matches=[p for p in photos if term in (' '.join([p['name'],p['comments'] or '',p['geo_name'] or '',*p['tags']])).casefold()]
            if term and user.semantic_search_topk:
                matches,search_status=self.semantic(request,cat,photos,matches,user,grant)
                return JsonResponse({'results':[cat.pig(p,user.id) for p in matches[:user.semantic_search_topk]],'fusion_search':search_status})
            return JsonResponse({'results':cat.groups(matches,user.id)})
        if path=='/api/photosedit/favorite':
            data=body(request);hashes=data.get('image_hashes',[])
            if not isinstance(hashes,list) or not 1<=len(hashes)<=500 or not isinstance(data.get('favorite'),bool):raise ValueError('收藏请求无效')
            chosen=[cat.photo(h,grant) for h in hashes];apply_metadata(cat,chosen,'is_favorite',data['favorite'],'fusion_preconditions' in data,data.get('fusion_preconditions'))
            return JsonResponse({'status':True,'updated':len(chosen)})
        if path=='/api/photosedit/savecaption':
            data=body(request);text=data.get('caption','')
            if not isinstance(text,str) or len(text)>4000:raise ValueError('照片说明过长')
            apply_metadata(cat,[cat.photo(data['image_hash'],grant)],'comments',text,'fusion_preconditions' in data,data.get('fusion_preconditions'));return JsonResponse({'status':True})
        if path=='/api/albums/user/list':return JsonResponse(page(request,[cat.album_wire(a,user.id) for a in cat.albums(grant)]))
        if path=='/api/albums/user/edit' and request.method=='POST':
            return JsonResponse(create_album(cat,grant,cfg,user.id,body(request)))
        match=re.fullmatch(r'/api/albums/user/(edit/)?(\d+)',path)
        if match:
            wire=int(match[2])
            if request.method=='GET':
                album=next((a for a in cat.albums(grant) if a['id']==wire),None)
                if not album:raise PermissionError('相册不存在或未授权')
                return JsonResponse(dict(**cat.album_wire(album,user.id),date='',location='',grouped_photos=cat.groups(album['items'],user.id)))
            data=body(request)
            if match[1] and ('photos' in data or 'removedPhotos' in data) and 'fusion_preconditions' not in data:
                # Older LP clients include their cached title when changing
                # membership. Renaming is the dedicated album endpoint; never
                # let that incidental old title overwrite a desktop rename.
                data.pop('title',None)
            result=edit_album(cat,grant,wire,data,request.method)
            return HttpResponse(status=204) if result is None else JsonResponse(result)
        match=re.fullmatch(r'/api/photos/([^/]+)(/albums)?',path)
        if match:
            p=cat.photo(match[1],grant)
            if match[2]:return JsonResponse({'results':[cat.album_wire(a,user.id) for a in cat.albums(grant) if any(x['uuid']==p['uuid'] for x in a['items'])]})
            return JsonResponse(cat.detail(p,user.id,desktop))
        if path in ('/api/exists','/api/photos/exists','/api/checkphotos'):
            return JsonResponse({'results':[]})
        if path.startswith('/api/exists/'):
            match=re.fullmatch(r'/api/exists/([0-9a-f]{32})(\d+)',path)
            if not match or int(match[2])!=user.id:raise PermissionError('校验账号不匹配')
            found=next((p for p in cat.photos(grant,True) if p['image_hash']==match[1]+str(user.id)),None)
            return JsonResponse({'exists':bool(found),'photo_id':found['uuid'] if found else None})
        if desktop:
            # Analysis/admin remain available to the local owner. Their photos
            # are derived AI records; they never replace the master PF catalog.
            return self.get_response(request)
        # A scoped phone account must never fall through to LP's unscoped API.
        return JsonResponse({'detail':'此操作由 Photo Fusion 电脑端管理'},status=403)

    def management(self,request,cat,cfg,user,path):
        from rest_framework_simplejwt.tokens import RefreshToken
        from django.contrib.auth import get_user_model
        if path=='/api/fusion/desktop':
            user.scan_directory=cfg['ownerScan'];user.upload_directory=cfg['ownerUpload'];user.save(update_fields=['scan_directory','upload_directory'])
            refresh=RefreshToken.for_user(user);refresh['fusion_desktop']=True
            return JsonResponse({'user':self.profile(cat,cfg,user,None,True),'access':str(refresh.access_token),'refresh':str(refresh)})
        if path=='/api/fusion/status':
            users={u.id:u for u in get_user_model().objects.filter(id__in=[g['user_id'] for g in cat.grants()])}
            return JsonResponse(dict(enabled=cfg.get('enabled',False),currentLibrary=cfg['currentLibrary'],libraries=[dict(id=x['id'],name=x['name']) for x in cfg['libraries']],accounts=[dict(id=g['user_id'],username=users[g['user_id']].username,libraries=json.loads(g['libraries']),uploadLibrary=g['upload_library'],enabled=bool(g['enabled']),permissions=json.loads(g['permissions'])) for g in cat.grants() if g['user_id'] in users],changed=cat.revision_stamp()))
        if path=='/api/fusion/accounts' and request.method=='POST':
            data=body(request);name=str(data.get('username','')).strip().lower();password=data.get('password','')
            if not re.fullmatch(r'[\w.@+-]{1,100}',name) or name.startswith('__'):raise ValueError('用户名无效')
            permissions=data.get('permissions')
            if permissions is not None and (not isinstance(permissions,dict) or set(permissions)-{'upload','edit','delete','share'} or any(type(v)!=bool for v in permissions.values())):raise ValueError('操作权限无效')
            target=get_user_model().objects.filter(username=name).first()
            if target is None and len(password)<8:raise ValueError('新账号密码至少 8 位')
            if password and len(password)<8:raise ValueError('密码至少 8 位')
            libraries=data.get('libraries',[]);upload=data.get('uploadLibrary')
            valid={x['id']:x for x in cfg['libraries']}
            if not libraries or not set(libraries)<=set(valid) or upload not in libraries:raise ValueError('请选择有效的可访问图库和上传图库')
            if target is None:target=get_user_model().objects.create_user(username=name,password=password,email='')
            elif password:target.set_password(password)
            target.is_active=True;target.scan_directory=valid[upload]['uploadView'];target.upload_directory=valid[upload]['uploadView']+'/originals';target.save()
            revision=cat.save_grant(target.id,libraries,upload,bool(data.get('enabled',True)),data.get('permissions'));cat.changed()
            return JsonResponse({'id':target.id,'username':target.username,'revision':revision})
        if path=='/api/fusion/changes':return JsonResponse({'changed':cat.revision_stamp()})
        return JsonResponse({'detail':'未知电脑管理操作'},status=404)

    def profile(self,cat,cfg,user,grant,desktop):
        # Includes the fixed mobile User schema's required fields.
        permissions={key:bool(desktop or json.loads(grant['permissions']).get(key,False)) for key in ('upload','edit','delete','share')}
        return dict(fusion_permissions=permissions,fusion_permissions_revision=str(grant['revision']) if grant else 'desktop',id=user.id,username='本机主图库' if desktop else user.username,email=user.email or '',scan_directory=cfg['ownerScan'] if desktop else user.scan_directory,upload_directory=user.upload_directory or '',is_superuser=bool(desktop),confidence=0.1,transcode_videos=True,semantic_search_topk=user.semantic_search_topk,fusion_search_min_similarity=fusion_search_settings.get(cat,user.id),first_name='',last_name='',public_photo_samples=[],public_photo_count=0,date_joined=user.date_joined.isoformat(),photo_count=len(cat.photos(grant)),favorite_min_rating=1,rating_mode='favorite',image_scale=1,default_timezone='UTC',avatar=None,avatar_url=None,nextcloud_server_address='',nextcloud_username='',nextcloud_scan_directory='',save_metadata_to_disk='OFF',datetime_rules='[]',public_sharing=False,min_cluster_size=2,min_samples=1,cluster_selection_epsilon=0.0,llm_settings={})

    def login(self,request,cat,cfg):
        from django.contrib.auth import get_user_model
        from rest_framework_simplejwt.tokens import RefreshToken
        from api.accounts.throttling import SignInRateThrottle
        from types import SimpleNamespace
        data=body(request);throttle=SignInRateThrottle()
        if not throttle.allow_request(SimpleNamespace(data=data,META=request.META,headers=request.headers),None):
            response=JsonResponse({'detail':'登录尝试过于频繁，请稍后重试'},status=429);response['Retry-After']=max(1,int(throttle.wait() or 60));return response
        name=str(data.get('username','')).strip().lower();user=get_user_model().objects.filter(username=name,is_active=True).first()
        grant=cat.grant(user.id) if user else None
        if not cfg.get('enabled') or not grant or not grant['enabled'] or not user.check_password(data.get('password','')):
            return JsonResponse({'detail':'账号或密码不正确，或电脑未开启该账号的手机连接'},status=401)
        token=RefreshToken.for_user(user);token['fusion_revision']=grant['revision']
        return JsonResponse({'access':str(token.access_token),'refresh':str(token)})

    def refresh(self,request,cat,cfg):
        from rest_framework_simplejwt.tokens import RefreshToken
        try:
            token=RefreshToken(body(request)['refresh']);grant=cat.grant(int(token['user_id']))
            if not cfg.get('enabled') or not grant or not grant['enabled'] or token.get('fusion_revision')!=grant['revision']:raise ValueError()
            return JsonResponse({'access':str(token.access_token)})
        except Exception:return JsonResponse({'detail':'连接权限已更新，请重新登录'},status=401)

    def media(self,request,cat,grant):
        parts=request.path.strip('/').split('/')
        if len(parts)!=3:raise PermissionError('媒体不存在')
        kind,key=parts[1:];motion=key.endswith('_motion')
        if kind in ('faces','square_thumbnails','square_thumbnails_small') and key.startswith('pfface_'):
            return self.bytes(fusion_people.People(cat,grant).thumbnail(key),'image/jpeg')
        p=cat.photo(key.removesuffix('_motion'),grant)
        if kind in ('square_thumbnails','square_thumbnails_small','thumbnails_big'):
            data=cat.thumbnail(p);return self.bytes(data,'image/webp' if data[:4]==b'RIFF' else 'image/png' if data[:4]==b'\x89PNG' else 'image/jpeg')
        if kind not in ('photos','embedded_media'):raise PermissionError('媒体不存在')
        path=p['path'];offset=0;length=None;digest=None
        if motion:
            if p['live_photo_video_id']:
                with cat.db(p['library']) as c:r=c.execute('SELECT a.name,f.path FROM afiles a JOIN afolders f ON a.folder_id=f.id WHERE a.id=?',(p['live_photo_video_id'],)).fetchone()
                if not r:raise PermissionError('实况视频不存在')
                path=str(Path(r['path'])/r['name'])
            elif p['motion_photo_offset']:
                offset=int(p['motion_photo_offset']);length=p.get('motion_photo_length')
                from fusion_share_media import motion_digest
                digest=motion_digest(p)
            else:raise PermissionError('实况视频不存在')
        if not Path(path).resolve().is_relative_to(Path(p['root_path']).resolve()):raise PermissionError('媒体不在授权原片目录中')
        from fusion_share_media import stream as stream_media
        response=stream_media(request,path,offset=offset,mime='video/mp4' if motion else mimetypes.guess_type(path)[0] or 'application/octet-stream',allow_empty=True,length=length,expected_sha256=digest)
        response['Cache-Control']='no-store'
        return response

    def bytes(self,data,mime):
        from django.http import HttpResponse
        response=HttpResponse(data,content_type=mime);response['Cache-Control']='no-store';return response

    def sync(self,request,cat,grant,user,path):
        feed=path.removeprefix('/api/sync/');items=[]
        if feed=='counts':return JsonResponse(dict(photos=len(cat.photos(grant,True)),persons=len(fusion_people.People(cat,grant).people),user_albums=len(cat.albums(grant)),auto_albums=len(fusion_events.events(cat,grant)),thing_albums=len(fusion_scenes.albums(cat,grant)),place_albums=len(cat.places(grant)),tags=len(cat.tags(grant)),server_time=now_iso()))
        if feed=='photos':
            return JsonResponse(cat.sync_photo_page(grant,user.id,request.GET.get('cursor'),
                max(1,min(1000,int(request.GET.get('page_size','1000'))))))
        elif feed=='persons':items=fusion_people.People(cat,grant).sync_rows()
        elif feed=='albums/user':items=[dict(id=a['id'],title=a['title'],owner_id=user.id,locked=bool(a['folder']),favorited=False,shared=0,cover_hash=a['items'][0]['image_hash'] if a['items'] else None,photo_count=len(a['items']),created_on=0 if not a['created_on'] else int(__import__('datetime').datetime.fromisoformat(a['created_on']).timestamp()*1000),photo_ids=[p['uuid'] for p in a['items']]) for a in cat.albums(grant)]
        elif feed=='albums/tag':items=[dict(id=t['id'],title=t['name'],photo_count=t['photo_count'],cover_hashes=[p['image_hash'] for p in t['items'][:4]]) for t in cat.tags(grant)]
        elif feed=='albums/place':items=[dict(id=t['id'],title=t['title'],photo_count=t['photo_count'],geolocation_level=t['geolocation_level'],cover_hashes=[p['image_hash'] for p in t['items'][:4]]) for t in cat.places(grant)]
        elif feed=='albums/auto':items=fusion_events.sync_rows(cat,grant)
        elif feed=='albums/thing':items=fusion_scenes.sync_rows(cat,grant)
        elif feed not in ('persons','albums/auto','albums/thing','albums/place','sharing'):raise ValueError('未知同步类型')
        return JsonResponse(cat.sync(user.id,feed,items,request.GET.get('cursor'),max(1,min(1000,int(request.GET.get('page_size','1000'))))))

    def upload(self,request,cfg,cat,grant,user,path):
        # The official uploader and checksum/resume behavior remain intact.
        if path.endswith('/complete'):
            library=next(lib for lib in cfg['libraries'] if lib['id']==grant['upload_library'])
            with exclusive(library['database']):
                if Path(library['database']+'.fileops.pending').exists():raise FileOperationBusy()
                # Album ids now belong to Photo Fusion; do not send them to LP.
                original=request.POST
                album_id=original.get('album_id')
                if album_id:
                    lib,_=cat.local_id('album',album_id,grant)
                    if lib!=grant['upload_library']:raise ValueError('上传相册属于其他图库')
                previous={p['uuid'] for p in cat.photos(grant)} if album_id else set()
                if album_id:
                    data=original.copy();data.pop('album_id',None);request._post=data
                response=JsonResponse({}) if getattr(request,'_fusion_resume_recovered',False) else self.get_response(request)
                if 200<=response.status_code<300:
                    imported=cat.import_uploads(grant['upload_library'])
                    # Reuse the pinned uploader's capture-time parser, but keep
                    # PF's local-time epoch convention and never overwrite EXIF.
                    from api.views.upload import parse_device_timestamp,parse_utc_offset
                    offset=parse_utc_offset(original.get('device_tz_offset'))
                    device_time=parse_device_timestamp(original.get('device_created_at'),offset,user.default_timezone) or parse_device_timestamp(original.get('device_modified_at'),offset,user.default_timezone)
                    if device_time and imported:
                        stamp=int(device_time.replace(tzinfo=None).timestamp())
                        # The scan can also discover an older file copied into
                        # this upload folder. Only the completed checksum's new
                        # rows receive this request's device timestamp.
                        with cat.state() as state:
                            targets={r[0] for r in state.execute('SELECT file_id FROM content_hashes WHERE library=? AND md5=?',(grant['upload_library'],str(original.get('md5','')).lower()))}
                        with cat.db(grant['upload_library'],True) as c:
                            for identifier in set(imported)&targets:c.execute('UPDATE afiles SET taken_date=COALESCE(taken_date,?) WHERE id=?',(stamp,identifier))
                    if cfg.get('nativeBridge'):
                        import fusion_media_jobs
                        fusion_media_jobs.enqueue(cat,grant['upload_library'],user.id,imported)
                        files=[p for p in cat.photos(grant) if p['library']==grant['upload_library'] and p['id'] in imported]
                        fusion_analysis.enqueue(cat,grant['upload_library'],user.id,files,automatic=True)
                    if album_id:self.add_uploaded_album(cat,grant,album_id,previous)
                    if hasattr(request,'_fusion_resume_finish'):request._fusion_resume_finish(response)
                return response
        return self.get_response(request)

    def add_uploaded_album(self,cat,grant,album_id,previous):
        # The uploader's album_id refers to a PF collection; original folders
        # are not writable album membership containers.
        lib,local=cat.local_id('album',album_id,grant)
        if lib!=grant['upload_library']:raise ValueError('上传相册属于其他图库')
        items=[p for p in cat.photos(grant) if p['library']==lib and p['uuid'] not in previous]
        with cat.db(lib,True) as c:
            for p in items:c.execute('INSERT OR IGNORE INTO acollections_files VALUES (?,?,?)',(local,p['id'],int(time.time())))

    def semantic(self,request,cat,photos,matches,user,grant):
        try:
            ranked,status=native_search(cat.config,cat,photos,request.GET.get('search','').strip(),user.semantic_search_topk,return_status=True,grant=grant,min_similarity=fusion_search_settings.get(cat,user.id))
        except NativeUnavailable as error:
            ranked=[];status=dict(mode='metadata',reason='native_unavailable',detail=str(error)[:600])
        seen={p['uuid'] for p in matches}
        for p in ranked:
            if p['uuid'] not in seen:matches.append(p);seen.add(p['uuid'])
        return matches,status
