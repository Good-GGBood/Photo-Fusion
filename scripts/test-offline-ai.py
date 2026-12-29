"""Offline AI routing, visibility, restart, update and deletion contracts."""
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "deployment/librephotos"))
import fusion_native as bridge


class Catalog:
    def __init__(self):
        self.visible = True
        self.photo = dict(library="one", id=1, version=42, incarnation="b"*32,
                          folder_search_excluded=False)

    def photos(self, grant, only_ids, library_id):
        assert only_ids == [1] and library_id == "one"
        return [self.photo] if self.visible else []


class Contracts(unittest.TestCase):
    def test_durable_isolated_index(self):
        schema = (ROOT/'src-tauri/src/offline_ai.sql').read_text(encoding='utf8')
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/'qa.db'
            conn = sqlite3.connect(path)
            conn.executescript("""
                CREATE TABLE afiles(id INTEGER PRIMARY KEY, size INTEGER, modified_at INTEGER,
                    e_orientation INTEGER, name TEXT, folder_id INTEGER, file_type INTEGER,
                    embeds BLOB, favorite INTEGER);
                INSERT INTO afiles VALUES(1,10,5,1,'sample.jpg',2,1,x'01',0);
            """)
            conn.executescript(schema)
            conn.execute("INSERT INTO fusion_local_ai_v1 VALUES(1,zeroblob(2048),'西湖')")
            conn.commit()
            conn.close()
            conn = sqlite3.connect(path)
            try:
                conn.executescript(schema)
                conn.execute("UPDATE afiles SET favorite=1")
                self.assertEqual(conn.execute("SELECT length(vector),printed FROM fusion_local_ai_v1").fetchone(), (2048,"西湖"))
                conn.execute("UPDATE afiles SET modified_at=6")
                self.assertEqual(conn.execute('SELECT count(*) FROM fusion_local_ai_v1').fetchone()[0],0)
                self.assertEqual(conn.execute('SELECT embeds FROM afiles').fetchone()[0],b'\x01')
                conn.execute("INSERT INTO fusion_local_ai_v1 VALUES(1,NULL,'新图')")
                conn.execute("DELETE FROM afiles")
                self.assertEqual(conn.execute("SELECT count(*) FROM fusion_local_ai_v1").fetchone()[0],0)
                self.assertEqual(conn.execute("SELECT revision FROM fusion_local_ai_revision").fetchone()[0],4)
            finally:
                conn.close()

    def route(self, space, embedding, visible=True):
        cat = Catalog()
        cat.visible = visible
        seen = []
        def rpc(config, action, data):
            seen.append(action)
            if action == "search_text":
                self.assertEqual(data["spaces"],1)
                self.assertEqual(data["libraries"],["one"])
                result = dict(active_model=0, supported=True, embedding=embedding)
                if space is not None:
                    result["space"]=space
                return result
            self.assertEqual(data.get("space"),space)
            self.assertEqual(data["embedding"],embedding)
            if action == "search_topk":
                self.assertEqual([x["id"] for x in data["scope"]],[1])
                return dict(library="one",stamp="a"*64,count=1,
                            items=[dict(id=1,score=0.8,version="42",incarnation="b"*32)])
            self.assertEqual(action,"search_revision")
            return dict(library="one",stamp="a"*64)
        with patch.object(bridge,"call",rpc):
            found=bridge.search({},cat,[cat.photo],"杭州",10)
        self.assertEqual(seen,["search_text","search_topk","search_revision"])
        self.assertEqual(found,[cat.photo] if visible else [])

    def test_base_protocol(self):
        self.route(None,[0.1]*512)

    def test_cnclip_protocol(self):
        self.route("cnclip16",[0.1]*512)

    def test_ocr_scope(self):
        self.route({"ocr":"杭州"},[])
        self.route({"ocr":"杭州"},[],False)

    def test_wrong_space(self):
        for space,vec in [("unknown",[0.1]),({"ocr":""},[]),({"ocr":"杭州"},[1]),("cnclip16",[])]:
            with self.assertRaises(bridge.NativeUnavailable):
                self.route(space,vec)


if __name__=="__main__":
    unittest.main()
