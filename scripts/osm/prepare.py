"""Derive the small bundled map and trusted Android installer manifest from the full China MBTiles."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import sqlite3


def digest(path):
    with path.open('rb') as src:
        return hashlib.file_digest(src, 'sha256').hexdigest()


def build(source, target):
    with sqlite3.connect(source.as_uri()+'?mode=ro', uri=True) as db:
        meta = dict(db.execute('SELECT name,value FROM metadata'))
        if (meta.get('name'), meta.get('format'), meta.get('maxzoom'), meta.get('compression')) != (
                'Photo Fusion OSM', 'pbf', '14', 'gzip'):
            raise ValueError('Unexpected map profile')
        if db.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
            raise ValueError('Damaged source')
        tmp = target / 'base.mbtiles.tmp'
        with sqlite3.connect(tmp) as out:
            out.executescript("""
                CREATE TABLE metadata(name TEXT PRIMARY KEY, value TEXT);
                CREATE TABLE tiles(zoom_level INTEGER,tile_column INTEGER,tile_row INTEGER,
                    tile_data BLOB,PRIMARY KEY(zoom_level,tile_column,tile_row)) WITHOUT ROWID;
            """)
            out.executemany('INSERT INTO metadata VALUES(?,?)', sorted(meta.items()))

            def add(query, args=()):
                out.executemany('INSERT OR IGNORE INTO tiles VALUES(?,?,?,?)',
                                db.execute('SELECT * FROM tiles WHERE '+query+' ORDER BY 1,2,3', args))

            add('zoom_level <= 4')
            for z in range(5, 8):
                n = 1 << z
                add('zoom_level=? AND tile_column BETWEEN ? AND ? AND tile_row BETWEEN ? AND ?',
                    (z, int(.69*n), int(.90*n), int(.52*n), int(.70*n)))
            for z in range(8, 15):
                n = 1 << z
                for lon, lat, radius in [(120.15, 30.25, 2 if z>=13 else 1),
                                         (108.32, 22.82, int(z>=12)), (106.63, 26.65, int(z>=12))]:
                    x = math.floor((lon+180)*n/360)
                    row = n-1-math.floor((1-math.asinh(math.tan(math.radians(lat)))/math.pi)*n/2)
                    add('zoom_level=? AND tile_column BETWEEN ? AND ? AND tile_row BETWEEN ? AND ?',
                        (z, x-radius, x+radius, row-radius, row+radius))
        out.close()
        tmp.replace(target/'base.mbtiles')
    manifest = {'bytes': source.stat().st_size, 'sha256': digest(source)}
    (target/'china.json').write_text(json.dumps(manifest, indent=2)+'\n', encoding='utf8', newline='\n')
    print('China', manifest, 'base', digest(target/'base.mbtiles'), (target/'base.mbtiles').stat().st_size)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    args = parser.parse_args()
    build(args.source.resolve(), Path(__file__).resolve().parents[2]/'mobile-client/apps/mobile/assets/atlas')
