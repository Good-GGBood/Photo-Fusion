"""Benchmark fixed licensed natural photos through a running isolated native QA app.

No model is loaded in this script. See docs/fusion/BILINGUAL-NATURAL-ACCEPTANCE.md.
"""
from pathlib import Path
import argparse,hashlib,json,math,sqlite3,sys,time
import numpy as np
import requests
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_native import call
from fusion_catalog import Catalog
p=argparse.ArgumentParser(description=__doc__);p.add_argument('--model',type=int,choices=[0,1],required=True);p.add_argument('--http',action='store_true');p.add_argument('--work',type=Path,required=True);p.add_argument('--profile',type=Path,required=True);p.add_argument('--photo-root',type=Path,required=True);p.add_argument('--qa-receipt',type=Path,required=True);p.add_argument('--manifest',type=Path,default=ROOT/'scripts/fixtures/bilingual/COCO-1000-EN-ZH.json');args=p.parse_args()
W=args.work.resolve();assert W.is_relative_to((ROOT/'work').resolve());W.mkdir(parents=True,exist_ok=True)
photo_root=args.photo_root.resolve();assert photo_root.is_relative_to((ROOT/'work').resolve())
qa=json.loads(args.qa_receipt.read_text(encoding='utf-8'));assert qa['identifier'].startswith('local.photofusion.qa.');assert Path(qa['profile']).resolve()==args.profile.resolve();assert hashlib.sha256(Path(qa['binary']).read_bytes()).hexdigest()==qa['exeSha256']
profile=args.profile.resolve();assert profile.name.startswith('local.photofusion.qa.')
cfg=json.loads((profile/'mobile-connect/host-private.json').read_text(encoding='utf-8'))
assert cfg['currentLibrary']=='default' and len(cfg['libraries'])==1
for lib in cfg['libraries']:assert Path(lib['database'].removeprefix('\\\\?\\')).resolve().is_relative_to(profile.resolve())
assert cfg['host']=='127.0.0.1'
frozen_path=args.manifest.resolve();frozen=json.loads(frozen_path.read_text(encoding='utf-8'))
verified=frozen;assert len(verified['images'])==1000
for row in verified['images']:assert hashlib.sha256((photo_root/row['file_name']).read_bytes()).hexdigest()==row['sha256']
cat=Catalog(cfg);photos=cat.photos({'libraries':'["default"]'});assert len(photos)==1000
assert {r['name'] for r in photos}=={r['file_name'] for r in verified['images']}
by_id={r['id']:r for r in photos};scope=[dict(id=r['id'],version=str(r['version']),incarnation=r['incarnation']) for r in photos]
db=Path(cfg['libraries'][0]['database'].removeprefix('\\\\?\\'))
with sqlite3.connect(db.as_uri()+'?mode=ro',uri=True) as c:vectors={r[0]:r[1] for r in c.execute('select id,embeds from afiles')}
assert len(vectors)==1000 and all(v is not None and len(v)==2048 for v in vectors.values())
vector_digest=hashlib.sha256(b''.join(str(k).encode()+vectors[k] for k in sorted(vectors))).hexdigest()
ids=sorted(vectors);matrix=np.stack([np.frombuffer(vectors[i],dtype='<f4') for i in ids]).astype('float64');norms=np.linalg.norm(matrix,axis=1)
initial=call(cfg,'status');assert initial['loaded'] and initial['model']['activeModel']==args.model
session=requests.Session();session.trust_env=False;session.headers['X-Photo-Fusion-Desktop']=cfg['secret']
languages=['english'] if args.model==0 else ['english','chinese'];results=[];start=time.monotonic()
for language in languages:
    for qi,query in enumerate(frozen['queries']):
        tick=time.monotonic();text=query[language];encoded=call(cfg,'search_text',{'text':text})
        assert encoded['supported'] is True and len(encoded['embedding'])==512
        ranked=call(cfg,'search_topk',{'library':'default','embedding':encoded['embedding'],'scope':scope,'limit':10})['items']
        assert len(ranked)==10 and len({r['id'] for r in ranked})==10
        q=np.array(encoded['embedding'],dtype='float64');scores=(matrix@q)/(norms*np.linalg.norm(q));independent=sorted(zip(ids,scores),key=lambda v:(-v[1],v[0]))[:10]
        assert [r['id'] for r in ranked]==[r[0] for r in independent], 'Native/independent top10 differ'
        assert max(abs(a['score']-float(b[1])) for a,b in zip(ranked,independent))<2e-6
        wanted=f"{query['imageId']:012d}.jpg";names=[by_id[r['id']]['name'] for r in ranked]
        if args.http:
            response=session.get('http://127.0.0.1:8000/api/photos/searchlist/',params={'search':text},timeout=100);assert response.status_code==200
            shared=response.json()['results'];assert [r['id'] for r in shared[:10]]==[by_id[r['id']]['uuid'] for r in ranked], 'Actual HTTP/native UUID ranking differs'
        row=dict(language=language,queryIndex=qi,imageId=query['imageId'],captionId=query['captionId'],text=text,top10=[dict(id=r['id'],uuid=by_id[r['id']]['uuid'],name=by_id[r['id']]['name'],score=r['score']) for r in ranked],recallAt1=int(wanted in names[:1]),recallAt5=int(wanted in names[:5]),recallAt10=int(wanted in names),seconds=round(time.monotonic()-tick,4))
        results.append(row)
        (W/f'benchmark-model{args.model}-checkpoint.json').write_text(json.dumps(results,ensure_ascii=False),encoding='utf-8')
        if (qi+1)%10==0:print(language+' '+str(qi+1)+'/100',flush=True)
final=call(cfg,'status');assert final['model']['activeModel']==args.model and final['vision_key']==initial['vision_key']
with sqlite3.connect(db.as_uri()+'?mode=ro',uri=True) as c:after={r[0]:r[1] for r in c.execute('select id,embeds from afiles')}
assert hashlib.sha256(b''.join(str(k).encode()+after[k] for k in sorted(after))).hexdigest()==vector_digest
metrics={language:{key:sum(r[key] for r in results if r['language']==language)/100 for key in ['recallAt1','recallAt5','recallAt10']} for language in languages}
report=dict(passed=True,qaBinarySha256=qa['exeSha256'],qaIdentifier=qa['identifier'],physicalPhone=False,model=args.model,modelStatus=final,actualRunningDesktop=True,actualNativeOnnx=True,actualFrozenHttp=args.http,independentCosineCompared=True,syntheticVectors=0,encodedNaturalPhotos=1000,queriesFrozenSha256=hashlib.sha256(frozen_path.read_bytes()).hexdigest(),vectorSha256=vector_digest,visionIndexUnchanged=True,metrics=metrics,results=results,seconds=round(time.monotonic()-start,2),qualityScope='Fixed COCO 2017 license-filtered 1000-image subset, 100 paired source-caption queries. Exact image retrieval; valid semantically similar alternate photos are not counted. Observed benchmark, not a universal accuracy guarantee.')
(W/f'benchmark-model{args.model}-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(dict(passed=True,model=args.model,metrics=metrics,seconds=report['seconds'])),flush=True)
