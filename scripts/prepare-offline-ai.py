"""Prepare optional local Photo Fusion model packs. No photo access or remote Python code."""
from pathlib import Path
import argparse, hashlib, os, tempfile, json
import requests
os.environ.update(HF_HUB_OFFLINE='1',HF_HUB_DISABLE_TELEMETRY='1',OMP_NUM_THREADS='2')
URL = 'https://modelscope.cn/models/'
MODELS = {
    'cnclip': ('AI-ModelScope/chinese-clip-vit-base-patch16',
               '7b7b583c210c867410bc6bdb8a55fe14eec62999e0a9ea31ff222dc501f9cfbe',
               '97850313ab34f4fdeed3a7886b4db8b209a842a48d1cbda079abd071d12c7a2f'),
    'taiyi': ('Fengshenbang/Taiyi-CLIP-Roberta-102M-Chinese',
              'd679dcce5801d600bce716e1fa3e13508812b9cb4ff0ff6101d12a96b3a4eae9',
              'ccc998bb63e85f4990dcc56c95ca9b4af1f7905ae8ec735e1cf24c0265d75ce5')
}
VOCAB='45bbac6b341c319adc98a532532882e91a9cefc0329aa57bac9ae761c27b291c'
def digest(p):
    with p.open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()

def fetch(p, url, sha):
    if p.is_file() and digest(p)==sha:
        return
    with requests.Session() as s, tempfile.TemporaryDirectory(dir=p.parent) as folder:
        s.trust_env=False
        path=Path(folder)/p.name
        with s.get(url,timeout=(15,75),stream=True) as response:
            response.raise_for_status()
            with path.open('wb') as tmp:
                for block in response.iter_content(524288):
                    tmp.write(block)
        if digest(path)!=sha:
            raise RuntimeError('Model checksum mismatch for '+p.name)
        path.replace(p)

def export(kind, cache, out):
    import torch, tokenizers
    from transformers import BertForSequenceClassification, BertConfig, ChineseCLIPModel, ChineseCLIPConfig
    repo, weights, config_hash=MODELS[kind]
    for name,h in [('pytorch_model.bin',weights),('config.json',config_hash),('vocab.txt',VOCAB)]:
        fetch(cache/name,URL+repo+'/resolve/master/'+name,h)
    tokenizer=tokenizers.BertWordPieceTokenizer(str(cache/'vocab.txt'),lowercase=True)
    tokenizer.enable_truncation(max_length=128)
    tokenizer.save(str(out/'tokenizer.json'))
    cls,cfg=(BertForSequenceClassification,BertConfig) if kind=='taiyi' else (ChineseCLIPModel,ChineseCLIPConfig)
    config=cfg.from_json_file(str(cache/'config.json'))
    config._attn_implementation='eager'
    with torch.device('meta'):
        model=cls(config)
    state=torch.load(cache/'pytorch_model.bin',map_location='cpu',weights_only=True,mmap=True)
    diff=model.load_state_dict(state,strict=False,assign=True)
    if diff.missing_keys or any(not k.endswith('position_ids') for k in diff.unexpected_keys):
        raise ValueError(str(diff))
    for layer in model.modules():
        for name,buf in layer.named_buffers(recurse=False):
            if buf.is_meta:
                if name not in ('position_ids','token_type_ids'):
                    raise ValueError(name)
                setattr(layer,name,torch.arange(buf.shape[-1]).expand(1,-1) if name=='position_ids' else torch.zeros(buf.shape,dtype=buf.dtype))
    class Adapter(torch.nn.Module):
        def __init__(self, vision):
            super().__init__()
            self.inner=model
            self.vision=vision
        def forward(self, x):
            if self.vision:
                return self.inner.get_image_features(pixel_values=x).pooler_output
            if kind=='taiyi':
                return self.inner(input_ids=x).logits
            return self.inner.get_text_features(input_ids=x).pooler_output
    model.eval()
    with torch.inference_mode():
        for name in (['text','vision'] if kind=='cnclip' else ['text']):
            print('Exporting',kind,name,flush=True)
            is_image=name=='vision'
            wrapper=Adapter(is_image).eval()
            x=torch.ones((1,3,224,224)) if is_image else torch.tensor([[101,136,132,106,778,102]])
            key='pixel_values' if is_image else 'input_ids'
            path=out/(name+'.onnx')
            torch.onnx.export(wrapper,(x,),str(path),input_names=[key],output_names=['embedding'],
                dynamic_axes=None if is_image else {key:{1:'tokens'}},opset_version=17,dynamo=False)
            import onnxruntime as ort, numpy as np
            options=ort.SessionOptions()
            options.intra_op_num_threads=2
            sess=ort.InferenceSession(str(path),options,providers=['CPUExecutionProvider'])
            for probe in ([x] if is_image else [x,torch.tensor([tokenizer.encode('红色双层巴士和行人').ids])]):
                actual=sess.run(None,{key:probe.numpy()})[0]
                if actual.shape!=(1,512) or not np.allclose(actual,wrapper(probe).numpy(),atol=0.001,rtol=0.001):
                    raise RuntimeError('Export did not reproduce original embeddings')
            del sess
            print(name,digest(path),flush=True)

ASSETS = {
    'faces': {
        'yunet.onnx': ('https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx','8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4'),
        'sface.onnx': ('https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx','0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79'),
    },
    'ocr': {
        'det.onnx': (URL+'RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/det/ch_PP-OCRv5_det_mobile.onnx','4d97c44a20d30a81aad087d6a396b08f786c4635742afc391f6621f5c6ae78ae'),
        'rec.onnx': (URL+'RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/rec/ch_PP-OCRv5_rec_mobile.onnx','5825fc7ebf84ae7a412be049820b4d86d77620f204a041697b0494669b1742c5')
    }
}

def prepare_assets(kind, cache, out):
    import shutil
    for name,(url,sha) in ASSETS[kind].items():
        fetch(cache/name,url,sha)
        shutil.copyfile(cache/name,out/name)
    if kind=='ocr':
        import onnx
        model=onnx.load(str(out/'rec.onnx'))
        chars=next(x.value for x in model.metadata_props if x.key=='character').splitlines()
        if len(chars)!=18383:
            raise ValueError('Unexpected dictionary')
        (out/'chars.json').write_text(json.dumps(['']+chars+[' '],ensure_ascii=False),encoding='utf8')

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('model',choices=[*MODELS,*ASSETS])
    parser.add_argument('--cache',required=True,type=Path)
    parser.add_argument('--output',required=True,type=Path)
    args=parser.parse_args()
    cache=args.cache/args.model
    cache.mkdir(parents=True,exist_ok=True)
    args.output.mkdir(parents=True,exist_ok=True)
    dest=args.output/args.model
    if dest.exists():
        raise FileExistsError(dest)
    with tempfile.TemporaryDirectory(dir=args.output) as folder:
        path=Path(folder)/args.model
        path.mkdir()
        if args.model in MODELS:
            export(args.model,cache,path)
        else:
            prepare_assets(args.model,cache,path)
        (path/'ready.json').write_text(json.dumps({p.name:digest(p) for p in path.iterdir()}),encoding='utf8')
        path.rename(dest)
if __name__=='__main__':
    main()
