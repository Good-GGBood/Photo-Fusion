"""Merge low zoom OSM water MVT layers into a compact Planetiler database, once."""
import argparse
import gzip
import json
import sqlite3
from pathlib import Path


def merge(path, ocean):
    with sqlite3.connect(ocean.resolve().as_uri()+'?mode=ro', uri=True) as src, sqlite3.connect(path) as db:
        def metadata(conn):
            return json.loads(conn.execute("SELECT value FROM metadata WHERE name='json'").fetchone()[0])
        info = metadata(db)
        if any(layer['id'] == 'ocean' for layer in info['vector_layers']):
            raise ValueError('Already merged')
        info['vector_layers'].extend(metadata(src)['vector_layers'])
        db.execute("UPDATE metadata SET value=? WHERE name='json'", (json.dumps(info, separators=(',', ':')),))
        next_id = db.execute('SELECT MAX(tile_data_id) FROM tiles_data').fetchone()[0]
        shared = {}
        added = 0
        for z,x,y,water in src.execute('SELECT * FROM tiles WHERE zoom_level<=9 ORDER BY 1,2,3'):
            # Keep world context only at overview scales. Coordinates here are TMS.
            if z > 5 and not (0.68 <= x/(1<<z) <= 0.91 and 0.50 <= y/(1<<z) <= 0.71):
                continue
            pos = z,x,y
            row = db.execute('SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?', pos).fetchone()
            if row:
                # A vector tile is a protobuf repeated field. Concatenate the two layer lists.
                data = gzip.compress(gzip.decompress(water)+gzip.decompress(row[0]), compresslevel=5, mtime=0)
            else:
                data = water
            if data not in shared:
                next_id += 1
                shared[data] = next_id
                db.execute('INSERT INTO tiles_data VALUES (?,?)', (next_id,data))
            db.execute('INSERT OR REPLACE INTO tiles_shallow VALUES (?,?,?,?)', (*pos,shared[data]))
            added += 1
        if added < 100:
            raise ValueError('Missing coastline')
        print('Merged water in', added, 'tiles')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',type=Path)
    parser.add_argument('water',type=Path)
    args = parser.parse_args()
    merge(args.source, args.water)
