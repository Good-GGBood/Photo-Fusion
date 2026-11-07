"""Indexed entries for the existing semantic job; never a separate executor.

Schema/transactions reuse SQLite and the host queue. Huey's SQLite storage was
reviewed as a mature row-per-payload example; no Huey code/dependency is copied.
"""
import json

BATCH=64
FIELDS='id,job_id,library,user_id,state,created,started,updated,finished,cursor,cancel,last_error,kind,lease'
SELECT='''SELECT '''+','.join('j.'+name for name in FIELDS.split(','))+''',
 COALESCE(p.total,j.payload_count,0) AS plan_count,
 COALESCE(p.error_count,0) AS plan_errors,COALESCE(p.ready,1) AS plan_ready,
 p.high_id,p.scan_id,p.origin,p.job_id IS NOT NULL AS normalized,
 CASE WHEN p.job_id IS NULL THEN j.errors ELSE '[]' END AS errors
 FROM analysis_jobs j LEFT JOIN analysis_plans p ON p.job_id=j.id'''

def _public(c,row):
    value=dict(row);value['payload']='[]'
    if value['normalized']:
        value['errors']='['+','.join(r[0] for r in c.execute('SELECT payload FROM analysis_plan_errors WHERE job_id=? ORDER BY position',(value['id'],)))+']'
    return value

def head(c,identifier,public=False,include_errors=True):
    query=SELECT if include_errors else SELECT.replace("CASE WHEN p.job_id IS NULL THEN j.errors ELSE '[]' END AS errors","'[]' AS errors")
    row=c.execute(query+' WHERE j.id=?',(identifier,)).fetchone()
    return (_public(c,row) if public else dict(row)) if row else None

def rows(c,libraries):
    if not libraries:return []
    libraries=sorted(libraries);marks=','.join('?' for _ in libraries)
    return [_public(c,row) for row in c.execute(SELECT+f' WHERE j.library IN ({marks}) ORDER BY j.id DESC',libraries).fetchall()]

def create(c,identifier,high=None,origin=None):
    c.execute('INSERT INTO analysis_plans(job_id,ready,high_id,origin) VALUES (?,?,?,?)',(identifier,int(high is None),high,origin))

def ensure(c,identifier):
    """One atomic legacy transfer, retaining positions, job ID, cursor and lease."""
    if c.execute('SELECT 1 FROM analysis_plans WHERE job_id=?',(identifier,)).fetchone():return
    row=c.execute('''SELECT cursor,payload_count,json_valid(payload) AND CASE WHEN json_valid(payload) THEN json_type(payload)='array' ELSE 0 END AS valid_plan,
      json_valid(errors) AND CASE WHEN json_valid(errors) THEN json_type(errors)='array' ELSE 0 END AS valid_errors
      FROM analysis_jobs WHERE id=? AND kind='semantic' ''',(identifier,)).fetchone()
    if not row or not row['valid_plan'] or not row['valid_errors'] or not 0<=row['cursor']<=row['payload_count']:raise ValueError('旧分析任务载荷或进度损坏，已停止该任务')
    if c.execute("SELECT 1 FROM analysis_jobs j,json_each(j.payload) e WHERE j.id=? AND e.type<>'object' LIMIT 1",(identifier,)).fetchone():raise ValueError('旧分析任务条目损坏，已停止该任务')
    c.execute('''INSERT INTO analysis_plan_items(job_id,position,source_key,payload)
      SELECT j.id,CAST(e.key AS INTEGER),json_extract(e.value,'$.source_key'),e.value
      FROM analysis_jobs j,json_each(j.payload) e WHERE j.id=?''',(identifier,))
    c.execute('''INSERT INTO analysis_plan_errors(job_id,position,source_key,payload)
      SELECT j.id,CAST(e.key AS INTEGER),CASE WHEN e.type='object' THEN json_extract(e.value,'$.source_key') ELSE NULL END,CASE e.type WHEN 'integer' THEN j.errors -> e.fullkey WHEN 'real' THEN j.errors -> e.fullkey WHEN 'text' THEN json_quote(e.value)
       WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' WHEN 'null' THEN 'null' ELSE CAST(e.value AS TEXT) END
      FROM analysis_jobs j,json_each(j.errors) e WHERE j.id=?''',(identifier,))
    errors=c.execute('SELECT count(*) FROM analysis_plan_errors WHERE job_id=?',(identifier,)).fetchone()[0]
    c.execute('INSERT INTO analysis_plans(job_id,total,error_count) VALUES (?,?,?)',(identifier,row['payload_count'],errors))
    c.execute("UPDATE analysis_jobs SET payload='[]',errors='[]' WHERE id=?",(identifier,))

def append(c,identifier,items):
    total=c.execute('SELECT total FROM analysis_plans WHERE job_id=?',(identifier,)).fetchone()[0]
    for value in items:
        key=value['source_key']
        if c.execute('SELECT 1 FROM analysis_plan_items WHERE job_id=? AND source_key=? LIMIT 1',(identifier,key)).fetchone():continue
        c.execute('INSERT INTO analysis_plan_items VALUES (?,?,?,?)',(identifier,total,key,json.dumps(value,separators=(',',':'),ensure_ascii=True)));total+=1
    c.execute('UPDATE analysis_plans SET total=? WHERE job_id=?',(total,identifier))
    return total

def item(c,identifier,position):
    row=c.execute('SELECT payload FROM analysis_plan_items WHERE job_id=? AND position=?',(identifier,position)).fetchone()
    return json.loads(row[0]) if row else None

def error(c,identifier,value):
    position=c.execute('SELECT error_count FROM analysis_plans WHERE job_id=?',(identifier,)).fetchone()[0]
    c.execute('INSERT INTO analysis_plan_errors VALUES (?,?,?,?)',(identifier,position,value.get('source_key') if isinstance(value,dict) else None,json.dumps(value,separators=(',',':'),ensure_ascii=True)))
    c.execute('UPDATE analysis_plans SET error_count=error_count+1 WHERE job_id=?',(identifier,))
