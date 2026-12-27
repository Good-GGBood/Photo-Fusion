"""Check an ARM64 Photo Fusion QA APK before testing it on an ARM-translating emulator."""
import argparse
import hashlib
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

# The pinned SDK after the release build strips debug symbols using NDK 27.1.12297006.
LIB = "lib/arm64-v8a/libAMapSDK_MAP_v10_1_700.so"
LIB_SHA256 = "315ccff4896f9eadac584e495215bb387dbff6fa1bdbdfcf87a8ad2c1c261bdf"


def verify(path: Path) -> None:
    with ZipFile(path) as apk:
        if hashlib.sha256(apk.read(LIB)).hexdigest() != LIB_SHA256:
            raise ValueError("AMap 10.1.700 ARM64 binary does not match the pinned SDK")
        for lib in [LIB, "lib/arm64-v8a/libreactnative.so"]:
            if apk.getinfo(lib).compress_type != ZIP_DEFLATED:
                raise ValueError(f"ARM translation requires install-time extraction of {lib}")

        # Android's compiled manifest uses either UTF-8 or UTF-16 string pools.
        manifest = apk.read("AndroidManifest.xml")
        for activity in [
            "local.photofusion.mobile.PhotoFusionMapActivity",
            "com.amap.api.maps.offlinemap.OfflineMapActivity",
        ]:
            if not any(activity.encode(enc) in manifest for enc in ("utf-8", "utf-16le")):
                raise ValueError(f"Missing activity in manifest: {activity}")

        bundle = apk.read("assets/index.android.bundle")
        for marker in (b"PhotoFusionMap", b"amap-native-open", b"amap-android-key"):
            if marker not in bundle:
                raise ValueError(f"Missing native AMap entry: {marker!r}")
        for marker in (b"amap-web", b"uri.amap.com/marker", b"webapi.amap.com"):
            if marker in bundle:
                raise ValueError(f"AMap web fallback is still bundled: {marker!r}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path)
    verify(parser.parse_args().apk)
    print("ARM64 QA package checks passed. Service authorization and offline data require device tests.")
