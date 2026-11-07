"""Page the existing task/history store in one read snapshot; never execute work.

Uses LibrePhotos PageFields and SQLite transactions. Old clients retain full
error arrays for their requested job/page; new clients request bounded errors.
"""
import json
from fusion_analysis_plan import FIELDS

SELECT='''SELECT '''+','.join('j.'+name for name in FIELDS.split(','))+''',
 COALESCE(p.total,j.payload_count,0) AS plan_count,
 COALESCE(p.ready,1) AS plan_ready,p.job_id IS NOT NULL AS normalized,
 CASE WHEN p.job_id IS NOT NULL THEN p.error_count
      WHEN j.legacy_error_count<0 THEN 1 ELSE COALESCE(j.legacy_error_count,0) END AS error_count,
 j.legacy_error_count
 FROM analysis_jobs j LEFT JOIN analysis_plans p ON p.job_id=j.id'''
CORRUPT={'message':'旧任务错误记录损坏；原始记录已保留，请重新提交分析任务'}

def options(query):
    limit=query.get('errors_limit');offset=int(query.get('errors_offset','0'))
    if limit is not None:
        limit=int(limit)
        if not 0<=limit<=100:raise ValueError('每次读取0至100条任务错误')
    if not 0<=offset<2**63:raise ValueError('任务错误页码无效')
    if offset and limit is None:raise ValueError('错误分页需要指定每页数量')
    return limit,offset

def _errors(c,row,offset,limit):
    total=row['error_count']
    if not total or limit==0 or offset>=total:return []
    count=total-offset if limit is None else min(limit,total-offset)
    if row['normalized']:
        values=c.execute('SELECT payload FROM analysis_plan_errors WHERE job_id=? ORDER BY position LIMIT ? OFFSET ?',(row['id'],count,offset))
    elif row['legacy_error_count'] is not None and row['legacy_error_count']<0:return [CORRUPT]
    else:
        # JSON stays in SQLite for immutable legacy history; normalized tasks
        # above read the existing (job_id,position) index. No full JSON in Python.
        values=c.execute('''SELECT CASE e.type WHEN 'integer' THEN j.errors -> e.fullkey
          WHEN 'real' THEN j.errors -> e.fullkey WHEN 'text' THEN json_quote(e.value)
          WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' WHEN 'null' THEN 'null'
          ELSE CAST(e.value AS TEXT) END FROM analysis_jobs j,json_each(j.errors) e
          WHERE j.id=? ORDER BY CAST(e.key AS INTEGER) LIMIT ? OFFSET ?''',(row['id'],count,offset))
    result=[]
    for value in values:
        try:result.append(json.loads(value[0]))
        except (ValueError,TypeError):result.append(CORRUPT)
    return result

def _wire(c,row,user,limit,offset,library_names):
    from fusion_analysis import wire
    row=dict(row);entries=_errors(c,row,offset,limit)
    row.update(payload='[]',errors=json.dumps(entries,ensure_ascii=False))
    value=wire(row,user);value['result']['error_count']=row['error_count']
    planning=row['kind']=='semantic' and not row['plan_ready'] and row['state'] in ('pending','running')
    phase='preparing' if planning else 'waiting' if row['state']=='pending' and row['last_error'] else {'pending':'queued','running':'processing'}.get(row['state'],row['state'])
    more=offset+len(entries)<row['error_count']
    value['fusion_job']=dict(kind=row['kind'],state=row['state'],phase=phase,planning=bool(planning),library_name=library_names.get(row['library'],''),
      detail=row['last_error'],error_count=row['error_count'],errors_page=dict(offset=offset,limit=limit,returned=len(entries),total=row['error_count'],has_more=more,next_offset=offset+len(entries) if more and entries else None))
    return value

def listing(request,cat,libraries,user):
    from fusion_analysis import schema
    limit,offset=options(request.GET)
    if offset:raise ValueError('请打开具体任务查看后续错误记录')
    number=max(1,int(request.GET.get('page','1')));size=max(1,min(1000,int(request.GET.get('page_size','100'))))
    start=(number-1)*size
    if start>=2**63:raise ValueError('任务页码过大')
    schema(cat);libraries=sorted(libraries);names={lib['id']:lib['name'] for lib in cat.config['libraries']}
    requested=request.GET.get('task_anchor')
    anchor=int(requested) if requested is not None else 0
    if not 0<=anchor<2**63:raise ValueError('任务快照编号无效')
    count=0;results=[]
    if libraries:
        marks=','.join('?' for _ in libraries);where=f' WHERE j.library IN ({marks})'
        with cat.state() as c:
            c.execute('BEGIN DEFERRED')
            anchor=int(requested) if requested is not None else c.execute('SELECT COALESCE(MAX(j.id),0) FROM analysis_jobs j'+where,libraries).fetchone()[0]
            if not 0<=anchor<2**63:raise ValueError('任务快照编号无效')
            where+=' AND j.id<=?';values=[*libraries,anchor]
            count=c.execute('SELECT count(*) FROM analysis_jobs j'+where,values).fetchone()[0]
            rows=c.execute(SELECT+where+' ORDER BY j.id DESC LIMIT ? OFFSET ?',[*values,size,start]).fetchall()
            results=[_wire(c,row,user,limit,0,names) for row in rows]
    def link(page):
        query=request.GET.copy();query['page']=str(page);query['task_anchor']=str(anchor);return request.path+'?'+query.urlencode()
    return dict(count=count,next=link(number+1) if start+size<count else None,previous=link(number-1) if number>1 else None,results=results,fusion_task_anchor=anchor)

def detail(request,cat,libraries,user,identifier):
    from fusion_analysis import schema
    limit,offset=options(request.GET)
    if not 0<identifier<2**63:raise PermissionError('任务不存在或未授权')
    schema(cat);libraries=sorted(libraries)
    if not libraries:raise PermissionError('任务不存在或未授权')
    names={lib['id']:lib['name'] for lib in cat.config['libraries']};marks=','.join('?' for _ in libraries)
    with cat.state() as c:
        c.execute('BEGIN DEFERRED')
        row=c.execute(SELECT+f' WHERE j.id=? AND j.library IN ({marks})',[identifier,*libraries]).fetchone()
        if not row:raise PermissionError('任务不存在或未授权')
        return _wire(c,row,user,limit,offset,names)
