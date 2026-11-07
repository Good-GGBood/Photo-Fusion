"""Explicit isolated native fixture recovery, prepare/offline/resume stages.

Stop the native fixture after --prepare, run --offline, restart the SAME fixture
without rewriting originals, and run --resume. The helper never changes a
personal library or starts a different model/index.
"""
from pathlib import Path
import hashlib,json,secrets,sys,time
ROOT=Path(__file__).resolve().parents[1];WORK=ROOT/'work/integration-phase13'
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_catalog import Catalog
from fusion_face_jobs import enqueue,step
from fusion_native import NativeUnavailable

def snapshot(cat):
    with cat.db('one') as c:
        return dict(people=[list(r) for r in c.execute('SELECT id,name,cover_face_id FROM persons ORDER BY id')],faces=[list(r) for r in c.execute('SELECT f.id,f.file_id,f.person_id,f.bbox,hex(f.embedding),s.manual,s.ignored,s.deleted FROM faces f JOIN fusion_face_state s ON s.face_id=f.id ORDER BY f.id')])

def main():
    stage=sys.argv[1];native=Path(json.loads((WORK/'native-fixture-spec.json').read_text(encoding='utf-8'))['work']);state=WORK/'recovery-private.json'
    if stage=='--prepare':
        ready=json.loads((native/'native-ready-private.json').read_text(encoding='utf-8'))
        cfg=dict(secret=secrets.token_hex(32),statePath=str(native/'recovery-host.db'),currentLibrary='one',cachePath=str(native/'recovery-cache'),libraries=ready['libraries'],nativeBridge=ready['nativeBridge']);cat=Catalog(cfg)
        before=snapshot(cat);job=enqueue(cat,'one',1);assert len(json.loads(job['payload']))==9
        step(cat);step(cat)
        with cat.state() as c:row=dict(c.execute('SELECT * FROM analysis_jobs WHERE id=?',(job['id'],)).fetchone())
        assert row['cursor']==2
        state.write_text(json.dumps(dict(cfg=cfg,before=before,job=job['id'],cursor=2),ensure_ascii=False),encoding='utf-8')
        print('PASS durable per-photo face cursor committed before native process stop',flush=True)
    else:
        value=json.loads(state.read_text(encoding='utf-8'));cfg=value['cfg'];cat=Catalog(cfg)
        if stage=='--offline':
            try:step(cat)
            except NativeUnavailable:pass
            else:raise AssertionError('Native process must actually be stopped')
            with cat.state() as c:row=dict(c.execute('SELECT * FROM analysis_jobs WHERE id=?',(value['job'],)).fetchone())
            assert row['cursor']==value['cursor'] and row['state']=='pending' and row['last_error'];assert snapshot(cat)==value['before']
            value['offlinePassed']=True;state.write_text(json.dumps(value,ensure_ascii=False),encoding='utf-8');print('PASS stopped native bridge retains pending cursor, review and model results',flush=True)
        elif stage=='--resume':
            assert value['offlinePassed'];ready=json.loads((native/'native-ready-private.json').read_text(encoding='utf-8'));cfg['nativeBridge']=ready['nativeBridge'];cat=Catalog(cfg);deadline=time.monotonic()+90
            while True:
                step(cat)
                with cat.state() as c:row=dict(c.execute('SELECT * FROM analysis_jobs WHERE id=?',(value['job'],)).fetchone())
                if row['state'] in ('done','failed'):break
                assert time.monotonic()<deadline;time.sleep(.05)
            assert row['state']=='done' and not json.loads(row['errors']) and row['cursor']==10,row
            assert snapshot(cat)==value['before']
            report=dict(passed=True,cursorBefore=2,cursorAfter=10,scope='Actual native fixture process stopped/restarted; durable per-photo retry skips completed detections and preserves exact native IDs/names/embeddings/manual review. Isolated public QA only, no GUI E2E claim.')
            (WORK/'native-recovery-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8');print('PASS actual native restart finishes same durable job without duplicate faces, renamed identities or changed manual review',flush=True)
        else:raise ValueError('Use --prepare, --offline or --resume')

if __name__=='__main__':main()
