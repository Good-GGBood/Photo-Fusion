"""Build local Android model assets from verified desktop packs. No photo access."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import tempfile

import numpy as np
import onnxruntime as ort
from onnxruntime.quantization import QuantType, quantize_dynamic


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def build(base, out):
    def copy(src, name, sha):
        if digest(src) != sha:
            raise ValueError("Unexpected model digest for " + src.name)
        shutil.copyfile(src, out / name)

    for name, sha in [
        ("text_model.onnx", "73baab855d406190da9faa498cfedf65f15cf309f4cc7385b7b032e6d08e5c3a"),
        ("vision_model.onnx", "583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299"),
        ("tokenizer.json", "b556ac8c99757ffb677208af34bc8c6721572114111a6e0aaf5fa69ff0b8d842"),
    ]:
        copy(base / name, name, sha)
    for pack, files in {"faces": ["yunet.onnx", "sface.onnx"],
                        "ocr": ["det.onnx", "rec.onnx", "chars.json"],
                        "cnclip": ["text.onnx", "vision.onnx", "tokenizer.json"]}.items():
        root = base / "offline-v1" / pack
        checks = json.loads((root / "ready.json").read_bytes())
        for name in files:
            source = root / name
            if pack != "cnclip":
                copy(source, name, checks[name])
                continue
            dest = out / ("cn_" + name)
            if name.endswith(".json"):
                copy(source, dest.name, checks[name])
                continue
            if digest(source) != checks[name]:
                raise ValueError("Unexpected Chinese-CLIP digest")
            print("Quantizing", name, flush=True)
            quantize_dynamic(source, dest, op_types_to_quantize=["MatMul", "Gather"],
                             weight_type=QuantType.QInt8, per_channel=False,
                             extra_options={"MatMulConstBOnly": True})
            settings = ort.SessionOptions()
            settings.intra_op_num_threads = 2
            image = name == "vision.onnx"
            samples = ([np.random.default_rng(i).standard_normal((1, 3, 224, 224)).astype("float32") for i in range(2)]
                       if image else [np.array([[101, 136, 132, 106, 778, 102]], dtype="int64"),
                                      np.array([[101, 2110, 3940, 102]], dtype="int64")])
            def embeddings(path):
                session = ort.InferenceSession(str(path), settings, providers=["CPUExecutionProvider"])
                return np.stack([session.run(None, {session.get_inputs()[0].name: x})[0][0] for x in samples])
            old, new = embeddings(source), embeddings(dest)
            cosine = (old * new).sum(axis=1) / np.linalg.norm(old, axis=1) / np.linalg.norm(new, axis=1)
            print(name, dest.stat().st_size, cosine, flush=True)
            if new.shape != (2, 512) or not np.isfinite(new).all() or not np.all(cosine > .93):
                raise ValueError("Quantization accuracy check failed")
    records = {p.name: digest(p) for p in sorted(out.iterdir())}
    (out / "manifest.json").write_text(json.dumps(records, indent=2), encoding="utf8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("models", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.output.parent) as temp:
        path = Path(temp) / "assets"
        path.mkdir()
        build(args.models, path)
        path.rename(args.output)
