"""Photo Fusion file management API for the desktop owner and granted phones."""
import re
from django.http import JsonResponse

from fusion_file_operations import enqueue, public, get
from fusion_file_plan import FileOperationError, plan, folders, position
from fusion_permissions import permit
import fusion_file_worker as worker


def handle(request,cat,grant,user_id,desktop,path,data):
    if not desktop and request.method=='POST' and path in ('/api/file-operations','/api/file-operations/preview'):
        permit(grant,'delete' if data.get('operation')=='delete' else 'edit')
    if path=='/api/file-operations/source' and request.method=='GET':
        photo=cat.photo(request.GET.get('photo_id',''),grant)
        return JsonResponse(dict(photo_id=photo['uuid'],position=position(cat,photo)))
    if path=='/api/file-operations/folders' and request.method=='GET':
        return JsonResponse(folders(cat,grant,request.GET.get('photo_id',''),request.GET.get('folder')))
    if path=='/api/file-operations/preview' and request.method=='POST':
        value=plan(cat,grant,data)
        return JsonResponse(dict(skipped=bool(value.get('skipped')),unchanged=bool(value.get('unchanged')),
            position=value.get('result') or value.get('position'),resources=len(value.get('resources',[]))))
    if path=='/api/file-operations':
        if request.method=='POST':
            library,row=enqueue(cat,grant,user_id,data,desktop);worker.wake()
            return JsonResponse(public(cat,library,row),status=200 if row['phase']=='done' else 202)
        if request.method=='GET':
            rows=[]
            for library in cat.libraries(grant):
                with cat.db(library['id']) as c:
                    for row in c.execute('SELECT id,user_id,operation_id,kind,phase,request,result,error,created_at FROM fusion_file_operations'+('' if desktop else ' WHERE user_id=?')+' ORDER BY id DESC LIMIT 100',() if desktop else (user_id,)):
                        rows.append((row['created_at'],public(cat,library['id'],row)))
            rows.sort(key=lambda item:item[0],reverse=True)
            return JsonResponse(dict(results=[r[1] for r in rows[:100]]))
    match=re.fullmatch(r'/api/file-operations/(\d+)(?:/(cancel|retry))?',path)
    if match:
        library,row=get(cat,grant,user_id,int(match[1]),desktop)
        action=match[2]
        if request.method=='GET' and not action:return JsonResponse(public(cat,library,row))
        if request.method=='POST' and action:
            if not desktop:permit(grant,'delete' if row['kind']=='delete' else 'edit')
            if action=='cancel':
                if row['result'] is not None or row['phase'] in ('done','failed','cancelled'):
                    raise FileOperationError('already_committed','文件位置已提交或任务已结束，无法取消',409)
                with cat.db(library,True) as c:c.execute('UPDATE fusion_file_operations SET cancel_requested=1 WHERE id=?',(row['id'],))
            else:
                if row['phase']!='needs_attention':raise FileOperationError('invalid_state','此任务无需手动恢复',409)
                with cat.db(library,True) as c:c.execute("UPDATE fusion_file_operations SET phase='recovering' WHERE id=?",(row['id'],))
            worker.wake()
            _,row=get(cat,grant,user_id,int(match[1]),desktop)
            return JsonResponse(public(cat,library,row),status=202)
    return JsonResponse({'detail':'未知文件管理操作'},status=404)
