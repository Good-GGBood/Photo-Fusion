# Photo Fusion offline map data

## Restore before building

Run `python scripts/osm/restore.py` from the repository with Python 3.11+. It gets the pinned base from the [osm-china-20261227](https://github.com/Good-GGBood/Photo-Fusion/releases/tag/osm-china-20261227) release and verifies SHA-256. For an offline checkout, place the release's `base.mbtiles` in a folder and run `python scripts/osm/restore.py --parts FOLDER`. Another offline option is `python scripts/osm/restore.py --apk PATH_TO_0.6.51_QA_APK`. This extracts and verifies just the map. The file under `mobile-client/apps/mobile/assets/atlas/` is a build input for Windows and Android. It stays out of Git.

The optional full archive is distributed as 20 numbered volumes under the same release. Download `Photo-Fusion-China-20261227.mbtiles.part001` through `.part020` to one folder. Run `python scripts/osm/restore.py --parts FOLDER --china OUTPUT_FOLDER` to create the single SHA-256 verified MBTiles file. Never install individual volumes. [Installation and coverage](../../docs/fusion/PHOTO-MAPS.md).

## Making a new edition

Use [Planetiler 0.9.3](https://github.com/onthegomap/planetiler/releases/tag/v0.9.3) and Java 21. The release JAR SHA-256 is `8e900f1c07c06fbb30c3bacfd3c0616e5c57956d437d3d4a636d3b13f9a97281`. The current edition was derived from the following inputs, licensed by [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) under ODbL 1.0. These sources change over time.

- [China extract](https://download.openstreetmap.fr/extracts/asia/china.osm.pbf), replication sequence 7432457 at 2026-12-27 00:28:41 UTC, SHA-256 `bb3ca455ddbda934a24349329ac93b4abbe3aa6960c4b3b8e71af10c86e17938`.
- [Simplified water polygons](https://osmdata.openstreetmap.de/data/water-polygons.html), Mercator split ZIP for overview zooms through 9, SHA-256 `f2d68299cde84271efbcba7dd4f46e1a5ed419947a4cc9254b66055aed9addb6`.

Run in a new scratch directory such as `work/osm-build` with the JAR, `china.osm.pbf` and `coast.zip` already present. Use absolute input paths if required. Do not overwrite a released archive.

```sh
java -Xmx2600m -XX:ActiveProcessorCount=5 -jar planetiler-0.9.3.jar generate-custom --schema=../../scripts/osm/atlas.yml --osm_path=china.osm.pbf --output=china.mbtiles --bounds=73,17,136,54 --maxzoom=14 --threads=5 --nodemap_type=sparsearray --nodemap_storage=mmap --multipolygon_geometry_storage=mmap --compress_temp=true --download=false
java -Xmx1300m -XX:ActiveProcessorCount=4 -jar planetiler-0.9.3.jar generate-custom --schema=../../scripts/osm/coast.yml --coast_path=coast.zip --output=coast.mbtiles --maxzoom=9 --threads=4 --download=false
python ../../scripts/osm/merge_coast.py china.mbtiles coast.mbtiles
python ../../scripts/osm/prepare.py china.mbtiles
```

The merge uses the Planetiler compact schema and adds a separate ocean layer. The base includes a China overview and small samples near Hangzhou, Nanning and Guiyang. Generation is not byte reproducible. For a new edition review both digests, `china.json`, the check script, the restore tool, the filenames, cache keys and the edition strings for all platforms. Do not substitute new bytes for an existing release. SQLite readers convert XYZ to [MBTiles](https://github.com/mapbox/mbtiles-spec) TMS rows. The Android full-screen renderer uses [MapLibre Native](https://github.com/maplibre/maplibre-native) with a local style and system text. The shared canvas uses [vector-tile-js](https://github.com/mapbox/vector-tile-js), pbf and fflate. Its palette takes inspiration from [OpenStreetMap Carto](https://github.com/openstreetmap-carto/openstreetmap-carto).

The vector decoder input is `mvt-entry.js`. To regenerate, copy it to a clean build directory as `entry.js`, install the versions and verify the npm integrity values in `assets/maps/SOURCES.json`, then run esbuild 0.25.12 with `entry.js --bundle --format=iife --global-name=OsmVector --minify --outfile=mvt.js.txt`. Check the notices and pinned SHA-256 before updating the file. Run `python scripts/prepare-mobile-map.py` and then `--check` from the root whenever shared JS changes.

A .pfosm region is an eight-byte PFOSM1 CRLF signature, little-endian manifest length and CRC32 of the rest, a UTF-8 JSON manifest, then concatenated gzip MVT blobs in coordinate order. The receiver reconstructs and compares the tile plan, checks sizes and verifies CRC32. This detects damage and does not authenticate a sender. Only import trusted packs. Android rebuilds the temporary regional database from bounded values and validates the national archive against a fixed SHA-256.

## Album map gestures

Run `python scripts/osm/measure_zoom.py PATH_TO_CHINA_MBTILES --touch --coverage` with Playwright and Edge installed. Use `--touch --fallback` to test without OffscreenCanvas. The touch trace checks pinch motion, canvas visibility, scale bar updates and photo position on a narrow viewport. It uses Chromium and a local tile bridge. Measure Android frame times separately on the target device.
