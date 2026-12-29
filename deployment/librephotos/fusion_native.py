"""Use the running desktop's existing AI engine; never load another model here."""
import base64
import io
import json
import math
import socket
import struct
import threading
import time
import re


class NativeUnavailable(ValueError):
    pass


# t_cloud/native.rs admits two calls and closes excess sockets immediately.
# Phone grids and background prefetch share this process. Apply backpressure
# before opening sockets, without serializing unrelated desktop operations.
_PREVIEW_SLOTS=threading.BoundedSemaphore(2)
_PREVIEW_WAIT_SECONDS=4.0


def call(config,action,payload=None):
    if action!='media_preview':
        return _exchange(config,action,payload)
    deadline=time.monotonic()+_PREVIEW_WAIT_SECONDS
    if not _PREVIEW_SLOTS.acquire(timeout=_PREVIEW_WAIT_SECONDS):
        raise NativeUnavailable('电脑正在生成预览，请稍后重试')
    try:
        # Other native jobs can occupy a slot too. Only retry read-only
        # previews on immediate disconnect, never server or decode errors.
        delays=iter((0.04,0.10,0.20))
        while True:
            try:
                return _exchange(config,action,payload)
            except NativeUnavailable as error:
                delay=next(delays,None)
                if (delay is None or time.monotonic()+delay>=deadline or
                        not isinstance(error.__cause__,(ConnectionResetError,ConnectionAbortedError,BrokenPipeError))):
                    raise
                time.sleep(delay)
    finally:
        _PREVIEW_SLOTS.release()


def _exchange(config,action,payload):
    media=action in ('media_index_photo','media_preview')
    bridge=config.get('nativeBridge') or {}
    if bridge.get('protocol')!=1 or type(bridge.get('port')) is not int or not 0<bridge['port']<65536 or not isinstance(bridge.get('token'),str):
        raise NativeUnavailable('请使用新版 Photo Fusion 桌面启动图库，连接媒体处理服务' if media else '请使用新版 Photo Fusion 桌面启动图库，连接共享 AI 引擎')
    data=json.dumps(dict(token=bridge['token'],action=action,payload=payload or {}),ensure_ascii=False).encode()
    if len(data)>2*1024*1024:raise NativeUnavailable('图片预览过大')
    def receive(connection,length):
        value=bytearray()
        while len(value)<length:
            chunk=connection.recv(length-len(value))
            if not chunk:
                if action=='media_preview' and length==4 and not value:
                    raise ConnectionResetError('预览连接已关闭')
                raise NativeUnavailable('电脑 AI 连接中断，请稍后重试')
            value.extend(chunk)
        return value
    try:
        with socket.create_connection(('127.0.0.1',bridge['port']),timeout=10) as connection:
            connection.settimeout(100);connection.sendall(struct.pack('!I',len(data))+data)
            length=struct.unpack('!I',receive(connection,4))[0]
            if not 0<length<=256*1024:raise NativeUnavailable('电脑 AI 响应无效')
            response=json.loads(receive(connection,length))
        if response.get('ok') is not True:raise NativeUnavailable(str(response.get('error') or '电脑 AI 暂未就绪')[:600])
        return response['value']
    except (OSError,KeyError,TypeError,json.JSONDecodeError,struct.error) as error:
        raise NativeUnavailable('无法连接电脑媒体处理服务，请确认桌面版正在运行' if media else '无法连接电脑共享 AI 引擎，请确认桌面版正在运行') from error


def embedding(config,action,payload):
    value=call(config,action,payload)
    vector=value.get('embedding')
    if not isinstance(vector,list) or not 1<=len(vector)<=4096 or any(type(v) not in (int,float) or not math.isfinite(v) for v in vector):
        raise NativeUnavailable('电脑 AI 向量格式无效')
    return vector


def image_embedding(config,image):
    return image_analysis(config,image)[0]


def image_analysis(config,image):
    from PIL import Image
    # A corrupt native thumbnail is a per-file error. Do not leave the entire
    # durable queue retrying a request which can never be decoded by the model.
    try:
        with Image.open(io.BytesIO(image)) as preview:
            if not 0<preview.width<=4096 or not 0<preview.height<=4096:raise ValueError('图片预览尺寸无效')
            preview.load()
            if len(image)>1000000:
                output=io.BytesIO();preview.convert('RGB').save(output,format='JPEG',quality=85);image=output.getvalue()
    except (OSError,Image.DecompressionBombError) as error:raise ValueError('图片预览损坏，无法进行 AI 分析') from error
    if len(image)>1000000:raise ValueError('图片预览过大，无法进行 AI 分析')
    value=call(config,'image',{'image':base64.b64encode(image).decode('ascii')})
    vector=value.get('embedding');key=value.get('vision_key')
    if not isinstance(vector,list) or not 1<=len(vector)<=4096 or any(type(v) not in (int,float) or not math.isfinite(v) for v in vector):raise NativeUnavailable('电脑 AI 向量格式无效')
    # Legacy callers require only the vector; new durable jobs require this
    # loaded-weight key before committing. Text model changes do not change it.
    return vector,key


def search(config,catalog,photos,term,limit,*,return_status=False,grant=None,min_similarity=None):
    """Native f32 ordering; authorize before TopK, bind every page to one revision.

    A failed/stale native query falls back explicitly to metadata at the host.
    There is deliberately no Python cosine/model/index fallback.
    """
    if min_similarity is not None and (type(min_similarity) not in (int,float) or not math.isfinite(min_similarity) or not 0 <= min_similarity <= 1):
        raise NativeUnavailable('搜索相似度筛选无效')
    value=call(config,'search_text',{'text':term,'spaces':1,'libraries':sorted({p['library'] for p in photos})})
    if not isinstance(value,dict) or type(value.get('supported')) is not bool or value.get('active_model') not in (0,1):raise NativeUnavailable('电脑搜索模型状态无效')
    status=dict(mode='semantic',reason=None,active_model=value['active_model'])
    if not value['supported']:
        if value.get('reason')!='unsupported_language':raise NativeUnavailable('电脑搜索语言状态无效')
        status.update(mode='metadata',reason='unsupported_language')
        return ([],status) if return_status else []
    query=value.get('embedding')
    space=value.get('space','clip32')
    if isinstance(space,dict) and set(space)=={'ocr'} and isinstance(space['ocr'],str) and 0<len(space['ocr'])<=500:
        if query!=[]:raise NativeUnavailable('图片文字检索响应无效')
    elif space not in ('clip32','cnclip16') or not isinstance(query,list) or not 1<=len(query)<=4096 or any(type(v) not in (int,float) or not math.isfinite(v) for v in query) or not any(query):
        raise NativeUnavailable('电脑搜索向量无效')
    if type(limit) is not int or not 1<=limit<=1000:raise NativeUnavailable('搜索数量无效')
    selected={(p['library'],p['id']):p for p in photos};scores=[];sources=[];scopes={}
    for (lib,id),photo in selected.items():scopes.setdefault(lib,[]).append(photo)
    for lib,eligible in sorted(scopes.items()):
        payload=dict(library=lib,embedding=query);stamp=None
        if space!='clip32':payload['space']=space
        for start in range(0,len(eligible),1000):
            batch=eligible[start:start+1000];batch_ids={p['id'] for p in batch};seen=set()
            scope=[dict(id=p['id'],version=str(p['version']),incarnation=p['incarnation']) for p in batch]
            value=call(config,'search_topk',dict(payload,scope=scope,limit=limit,**({'stamp':stamp} if stamp else {})))
            if not isinstance(value,dict) or value.get('library')!=lib or not isinstance(value.get('stamp'),str) or not re.fullmatch('[a-f0-9]{64}',value['stamp']):raise NativeUnavailable('电脑搜索来源无效')
            total=value.get('count');items=value.get('items')
            if type(total) is not int or not 0<=total<=len(batch) or not isinstance(items,list) or len(items)!=min(limit,total) or stamp is not None and stamp!=value['stamp']:raise NativeUnavailable('电脑搜索范围已变化，请重试')
            stamp=value['stamp']
            for item in items:
                if not isinstance(item,dict) or type(item.get('id')) is not int or item['id'] not in batch_ids or item['id'] in seen or type(item.get('score')) not in (int,float) or not math.isfinite(item['score']) or not isinstance(item.get('version'),str) or not re.fullmatch('0|[1-9][0-9]*',item['version']) or not isinstance(item.get('incarnation'),str) or not re.fullmatch('[a-f0-9]{32}',item['incarnation']):raise NativeUnavailable('电脑搜索照片版本无效')
                seen.add(item['id']);photo=selected.get((lib,item['id']))
                if photo:
                    if str(photo['version'])!=item['version'] or photo['incarnation']!=item['incarnation']:raise NativeUnavailable('搜索照片已变化，请重试')
                    scores.append((item['score'],lib,item['id'],photo))
            # Every global TopK member is in its partition's TopK. Merge only
            # bounded ID/score results, never all library vectors or pages.
            scores.sort(key=lambda row:(-row[0],row[1],row[2]));scores=scores[:limit]
        sources.append(dict(payload,stamp=stamp))
    # Resolve IDs again against current visibility/incarnations before truncating.
    fresh={}
    for lib in sorted({row[1] for row in scores}):
        ids=[row[2] for row in scores if row[1]==lib]
        for start in range(0,len(ids),1000):
            scope=dict(grant or {},libraries=json.dumps([lib]))
            fresh.update({(lib,p['id']):p for p in catalog.photos(scope,only_ids=ids[start:start+1000],library_id=lib) if not p['folder_search_excluded']})
    for payload in sources:
        value=call(config,'search_revision',payload)
        if not isinstance(value,dict) or value.get('library')!=payload['library'] or value.get('stamp')!=payload['stamp']:raise NativeUnavailable('搜索来源已变化，请重试')
    scores=[row for row in scores if (p:=fresh.get((row[1],row[2]))) and p['incarnation']==row[3]['incarnation'] and p['version']==row[3]['version']]
    scores.sort(key=lambda row:(-row[0],row[1],row[2]))
    if not scores and photos:status.update(mode='metadata',reason='no_index')
    if min_similarity is not None:
        # Desktop's threshold is an f32; use the identical boundary here.
        boundary=struct.unpack('!f',struct.pack('!f',min_similarity))[0]
        scores=[row for row in scores if row[0]>=boundary]
    result=[fresh[(lib,id)] for _,lib,id,_ in scores[:limit]]
    return (result,status) if return_status else result
