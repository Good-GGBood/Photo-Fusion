"""Synthetic catalog regressions for the second physical-phone feedback."""
from pathlib import Path
import contextlib
import json
import re
import shutil
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
WORK=ROOT/'work/real-phone-round2-20261203'
sys.path.insert(0,str(ROOT/'deployment/librephotos'))
from fusion_catalog import Catalog


class PhoneSyncThroughput(unittest.TestCase):
    def setUp(self):
        WORK.mkdir(exist_ok=True)
        self.root=Path(tempfile.mkdtemp(prefix='unit-',dir=WORK))
        self.cfg=dict(secret='synthetic-test-only',statePath=str(self.root/'state.db'),
            currentLibrary='one',cachePath=str(self.root/'cache'),libraries=[])
        source=(ROOT/'src-tauri/src/t_sqlite.rs').read_text(encoding='utf-8')
        for key in ('one','two'):
            images=self.root/key;images.mkdir()
            db=self.root/(key+'.db')
            with contextlib.closing(sqlite3.connect(db)) as c:
                for name in ('albums','afolders','afiles','athumbs','atags','afile_tags','acollections','acollections_files'):
                    match=re.search(r'"(CREATE TABLE IF NOT EXISTS '+name+r' \(.*?\))"',source,re.S)
                    self.assertIsNotNone(match)
                    c.execute(match[1])
                for name,kind in [('file_types','INTEGER DEFAULT 7'),('small_image_filter','INTEGER DEFAULT 0'),('excluded_folders',"TEXT DEFAULT '[]'")]:
                    c.execute('ALTER TABLE albums ADD COLUMN '+name+' '+kind)
                c.execute('INSERT INTO albums(id,name,path,created_at,modified_at) VALUES(1,?,?,1,1)',(key,str(images)))
                c.execute('INSERT INTO afolders(id,album_id,name,path) VALUES(1,1,?,?)',(key,str(images)))
                for n in range(1,13):
                    path=images/f'{n}.jpg';path.write_bytes(b'synthetic-metadata-fixture')
                    c.execute('''INSERT INTO afiles(id,folder_id,name,size,file_type,created_at,modified_at,taken_date,width,height)
                        VALUES(?,1,?,25,1,1,1,1,320,240)''',(n,path.name))
                c.commit()
            self.cfg['libraries'].append(dict(id=key,name=key,database=str(db),uploadPath=str(images/'uploads')))
        self.cat=Catalog(self.cfg)
        self.grant=dict(user_id=17,libraries=json.dumps(['one','two']),revision=1,enabled=1)

    def tearDown(self):
        # Only this test's newly generated workspace directory is disposable.
        self.assertEqual(self.root.resolve().parent,WORK.resolve())
        shutil.rmtree(self.root)

    def test_one_native_thumbnail_resolves_only_its_own_original(self):
        selected=self.cat.photos(self.grant)[0]
        resolve=Path.resolve
        with patch.object(Path,'resolve',autospec=True,side_effect=resolve) as paths:
            actual=self.cat.photo(selected['image_hash'],self.grant)
        self.assertEqual(actual['uuid'],selected['uuid'])
        self.assertLessEqual(paths.call_count,4)
        limited=dict(self.grant,libraries=json.dumps(['two' if selected['library']=='one' else 'one']))
        with self.assertRaises(PermissionError):self.cat.photo(selected['image_hash'],limited)
        with self.assertRaises(PermissionError):self.cat.photo('pf_bad_1',self.grant)

    def test_3006_rows_page_without_rebuilding_the_catalog(self):
        items=[dict(id=str(n),owner_id=17) for n in range(3006)]
        cursor=None;seen=[]
        with patch.object(Catalog,'sync_photos',return_value=items) as build:
            for n in range(35):
                # A new Catalog per request matches the real middleware.
                response=Catalog(self.cfg).sync_photo_page(self.grant,17,cursor,100)
                if n==0:self.assertEqual(response['total'],3006)
                seen.extend(item['id'] for item in response['items'])
                cursor=response['next_cursor']
                if not response['items']:break
            self.assertEqual(build.call_count,1)
        self.assertEqual(len(seen),3006)
        self.assertEqual(len(set(seen)),3006)

    def test_revision_change_emits_updates_and_tombstones(self):
        with patch.object(Catalog,'sync_photos',return_value=[dict(id='gone'),dict(id='kept',rating=0)]):
            first=self.cat.sync_photo_page(self.grant,17)
        self.cat.changed()
        with patch.object(Catalog,'sync_photos',return_value=[dict(id='kept',rating=1)]):
            result=self.cat.sync_photo_page(self.grant,17,first['next_cursor'])
        self.assertEqual(result['tombstones'],['gone'])
        self.assertEqual([(x['id'],x['rating']) for x in result['items']],[('kept',1)])

    def test_grant_and_account_changes_never_reuse_another_scope(self):
        def build(grant,user):return [dict(id=lib,owner_id=user) for lib in json.loads(grant['libraries'])]
        with patch.object(Catalog,'sync_photos',side_effect=build) as source:
            one=dict(self.grant,libraries='["one"]')
            first=self.cat.sync_photo_page(one,17)
            two=dict(self.grant,libraries='["two"]',revision=2)
            second=self.cat.sync_photo_page(two,17,first['next_cursor'])
            other=self.cat.sync_photo_page(two,18)
            self.assertEqual(source.call_count,3)
        self.assertEqual([x['id'] for x in second['items']],['two'])
        self.assertEqual(second['tombstones'],['one'])
        self.assertEqual(other['items'][0]['owner_id'],18)

    def test_changing_catalog_during_materialization_keeps_the_previous_feed(self):
        def unstable(*args):
            self.cat.changed()
            return [dict(id='unstable')]
        with patch.object(Catalog,'sync_photos',side_effect=unstable):
            with self.assertRaises(sqlite3.OperationalError):self.cat.sync_photo_page(self.grant,17)
        with self.cat.state() as c:
            self.assertEqual(c.execute('SELECT COUNT(*) FROM feed_rows').fetchone()[0],0)
            self.assertEqual(c.execute('SELECT COUNT(*) FROM photo_feed_snapshots').fetchone()[0],0)


if __name__=='__main__':unittest.main(verbosity=2)
