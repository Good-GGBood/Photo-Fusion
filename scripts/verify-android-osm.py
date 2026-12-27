"""Check the packaged Android map, including native code, without an Android SDK."""
import json
from pathlib import Path
import sys
import zipfile


def verify(apk):
    assets = Path(__file__).resolve().parents[1] / "mobile-client/apps/mobile/assets/atlas"
    with zipfile.ZipFile(apk) as bundle:
        names = bundle.namelist()
        if any(n.endswith(".pmtiles") for n in names):
            raise ValueError("Legacy offline archive")
        for file in ["base.mbtiles", "china.json", "atlas-style.json"]:
            if bundle.read("assets/" + file) != (assets / file).read_bytes():
                raise ValueError(f"Stale bundled map asset: {file}")
        style = json.loads(bundle.read("assets/atlas-style.json"))
        if any(not s.get("url", "").startswith("mbtiles://LOCAL_ARCHIVE") for s in style["sources"].values()):
            raise ValueError("Expected local vector source")
        if any("amap" in n.lower() for n in names if n.startswith("lib/")):
            raise ValueError("Legacy native map library")
        archs = {n.split("/")[1] for n in names if n.startswith("lib/") and n.endswith(".so")}
        if not archs or not all(f"lib/{abi}/libmaplibre.so" in names for abi in archs):
            raise ValueError("MapLibre missing from one or more ABIs")
        required = {b"Lorg/maplibre/android/maps/MapView;", b"PhotoFusionMapActivity"}
        for name in names:
            if not name.endswith(".dex"):
                continue
            dex = bundle.read(name)
            if b"Lcom/amap/api/maps/" in dex or b"Lcom/amap/api/location/" in dex:
                raise ValueError("Legacy map SDK found")
            required = {s for s in required if s not in dex}
        if required:
            raise ValueError("Missing native map or map activity")
        js = bundle.read("assets/index.android.bundle")
        # Hermes stores JavaScript strings as Latin-1 or UTF-16 based on content.
        def contains(m):
            return m in js or m.decode("ascii").encode("utf-16-le") in js

        if any(contains(m) for m in (b"build.protomaps.com", b"fusion-pmtiles-v1", b"amap-settings", b"amap-native-open", b"webapi.amap.com")):
            raise ValueError("Legacy map button or service found")
        if not all(contains(m) for m in (b"offline-native", b"fusion-osm-v1", b"offlineFileChunk", b"PhotoFusionMap")):
            raise ValueError("Incomplete map manager")
        print("Local OpenStreetMap and native MapLibre verified for", sorted(archs))


if __name__ == "__main__":
    verify(sys.argv[1])
