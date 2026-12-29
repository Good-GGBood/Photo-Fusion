"""Repack a verified base QA APK with uncompressed, digest-pinned local inference assets.

Output is unsigned. Run zipalign and sign with the original QA identity before installing.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
from zipfile import ZIP_STORED, ZipFile, ZipInfo


NOTICES = {
    "runtime": ("microsoft/onnxruntime/v1.22.0/LICENSE",
        "2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c"),
    "thirdparty": ("microsoft/onnxruntime/v1.22.0/ThirdPartyNotices.txt",
        "e9e90971a8e75a9a8ac0c6412e29c1202d079998389915aa485f46c816c3b4cc"),
    "yunet": ("opencv/opencv_zoo/main/models/face_detection_yunet/LICENSE",
        "c83b8120c50ccbd4c4f96edf53141bdd566ebb8f8e9227e415326aa1b1aba958"),
    "sface": ("opencv/opencv_zoo/main/models/face_recognition_sface/LICENSE",
        "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"),
    "ocr": ("PaddlePaddle/PaddleOCR/main/LICENSE",
        "3840c5c0c61c294264d2dd77b8777be6ddd90121ef4e0e64abcd22edea581d6e"),
    "clip": ("openai/CLIP/main/LICENSE",
        "987e63b32f6c89ff5160e429458a872ff048e6860b590a3912e938f9da8f14db"),
    "cnclip": ("OFA-Sys/Chinese-CLIP/master/MIT-LICENSE.txt",
        "aaaac89467b2ed90ff9dedb180c43a9007b96cab2396ae5991568fc1940a49b6"),
    "rapidocr": ("RapidAI/RapidOCR/main/LICENSE",
        "3e0af25fdd06aa9586ae97adb00ea927ebe5a3805ac77d2d3a81ce5f55693333"),
}


def notices(root, download):
    for name, (path, sha) in NOTICES.items():
        file = root / (name + ".txt")
        if not file.exists() and download:
            import urllib.request
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with opener.open("https://raw.githubusercontent.com/" + path, timeout=30) as response:
                data = response.read(1024 * 1024)
            if hashlib.sha256(data).hexdigest() != sha:
                raise ValueError("Check upstream license changes for " + name)
            root.mkdir(exist_ok=True, parents=True)
            file.write_bytes(data)
        data = file.read_bytes()
        if hashlib.sha256(data).hexdigest() != sha:
            raise ValueError("Unexpected notice " + name)
        yield file.name, data


def bundle(apk, pack, output, full, download_notices):
    root = Path(__file__).resolve().parents[1]
    expected = json.loads((root / "mobile-client/apps/mobile/plugins/phone-models.json").read_bytes())
    if json.loads((pack / "manifest.json").read_bytes()) != expected:
        raise ValueError("Model versions differ from the Android build")
    with ZipFile(apk) as source:
        if json.loads(source.read("assets/phone-models.json")) != expected:
            raise ValueError("APK manifest mismatch")
        with ZipFile(output, "x") as target:
            for entry in source.infolist():
                name = entry.filename
                if re.fullmatch(r"META-INF/(MANIFEST\.MF|[^/]+\.(?:SF|RSA|DSA|EC))", name, re.I):
                    continue
                if name.startswith("assets/phone-ai/"):
                    continue
                target.writestr(entry, source.read(entry))
            for name, notice in notices(pack.parent / "notices", download_notices):
                target.writestr(ZipInfo("assets/phone-licenses/" + name), notice)
            for name, sha in expected.items():
                if not full and name != "chars.json":
                    continue
                if not re.fullmatch("[a-z_]+[.](onnx|json)", name):
                    raise ValueError(name)
                with (pack / name).open("rb") as model:
                    if hashlib.file_digest(model, "sha256").hexdigest() != sha:
                        raise ValueError("Unexpected asset digest " + name)
                    model.seek(0)
                    info = ZipInfo("assets/phone-ai/" + name)
                    info.compress_type = ZIP_STORED
                    with target.open(info, "w") as dest:
                        shutil.copyfileobj(model, dest, 1024 * 1024)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path)
    parser.add_argument("pack", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--full", action="store_true")
    parser.add_argument("--download-notices", action="store_true")
    args = parser.parse_args()
    bundle(args.apk, args.pack, args.output, args.full, args.download_notices)
