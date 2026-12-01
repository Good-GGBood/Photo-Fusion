"""Real SQLite connection regression for desktop-selected database paths.

Only generated project work is used. UNC formatting is checked without opening
a network share; that check is not a cross-machine SMB acceptance claim.
"""
from pathlib import Path
import argparse
import hashlib
import json
import os
import sqlite3
import sys
from urllib.parse import unquote, urlsplit
import uuid

ROOT=Path(__file__).resolve().parents[1]


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work',type=Path,required=True)
    parser.add_argument('--runtime',type=Path,default=ROOT/'deployment/librephotos')
    args=parser.parse_args()
    runtime=args.runtime.resolve()
    sys.path.insert(0,str(runtime))
    import fusion_catalog
    assert Path(fusion_catalog.__file__).resolve()==runtime/'fusion_catalog.py'
    Catalog,database_uri=fusion_catalog.Catalog,fusion_catalog.database_uri
    work=Path(os.path.abspath(args.work))
    boundary=ROOT/'work'
    if work==boundary or not work.is_relative_to(boundary):
        raise ValueError('Use new generated project work only')
    for parent in (work,*work.parents):
        if parent.exists() and (parent.is_symlink() or getattr(parent.stat(follow_symlinks=False),'st_file_attributes',0)&0x400):
            raise ValueError('Linked test directories are protected')
        if parent==boundary:break
    if work.exists():raise ValueError('Use a fresh evidence directory')
    work.mkdir(parents=True)
    cases=[]
    homes=[work/'ordinary', work/'中文 空格 #100%']
    if os.name=='nt':
        homes.append(work/('long-'+uuid.uuid4().hex)/('nested-'*12)/('nested-'*12))
        assert len(str(homes[-1]/'catalog.db'))>260
    for home in homes:
        # Create long test paths with the explicit namespace instead of changing
        # the machine-wide long-path policy.
        native_home=Path('\\\\?\\'+str(home)) if os.name=='nt' else home
        native_home.mkdir(parents=True)
        path=native_home/'catalog.db'
        with sqlite3.connect(path) as db:
            db.execute('CREATE TABLE generated(id INTEGER PRIMARY KEY,value TEXT)')
            db.execute('INSERT INTO generated VALUES(1,?)',('before',))
        variants=[]
        if os.name!='nt' or len(str(home/'catalog.db'))<260:
            variants.append(('ordinary',home/'catalog.db'))
        if os.name=='nt':variants.append(('extended',path))
        for label, selected in variants:
            # Exercise the production context manager, including its access modes.
            catalog=Catalog.__new__(Catalog)
            catalog.config={'libraries':[{'id':'generated','database':str(selected)}]}
            with catalog.db('generated') as db:
                assert db.execute('SELECT value FROM generated WHERE id=1').fetchone()[0]=='before'
                try:db.execute("UPDATE generated SET value='forbidden'")
                except sqlite3.OperationalError:pass
                else:raise AssertionError('Read-only connection accepted a write')
            with catalog.db('generated',True) as db:
                db.execute("UPDATE generated SET value='committed' WHERE id=1")
            with catalog.db('generated') as db:
                assert db.execute('PRAGMA integrity_check').fetchall()[0][0]=='ok'
                assert db.execute('SELECT value FROM generated WHERE id=1').fetchone()[0]=='committed'
            try:
                with catalog.db('generated',True) as db:
                    db.execute("UPDATE generated SET value='rolled-back' WHERE id=1")
                    raise RuntimeError('generated rollback boundary')
            except RuntimeError:pass
            with catalog.db('generated') as db:
                assert db.execute('SELECT value FROM generated WHERE id=1').fetchone()[0]=='committed'
            with sqlite3.connect(path) as db:db.execute("UPDATE generated SET value='before'")
            cases.append(dict(pathKind=home.name,variant=label,readOnly=True,commit=True,rollback=True))
        missing=native_home/'missing.db'
        for write in (False,True):
            try:sqlite3.connect(database_uri(missing,write),uri=True)
            except sqlite3.OperationalError:pass
            else:raise AssertionError('Missing catalog was created')
            assert not missing.exists()
    formats=[]
    if os.name=='nt':
        for selected in [r'\\server\share\中文 #100%.db',r'\\?\UNC\server\share\中文 #100%.db',r'\\?\C:\中文 #100%.db']:
            uri=database_uri(selected)
            parsed=urlsplit(uri)
            assert parsed.scheme=='file' and not parsed.netloc
            assert unquote(parsed.path)==Path(selected).as_posix()
            assert parsed.query=='mode=ro' and not parsed.fragment
            formats.append(dict(authorityEmpty=True,pathPreserved=True,uncOrDevice=True))
    report=dict(passed=True,platform=os.name,python=sys.version.split()[0],realConnectionCases=cases,uriFormatCases=formats,
                missingCatalogNeverCreated=True,networkShareOpened=False,personalDataOpened=False,
                sourceSha256=hashlib.sha256((runtime/'fusion_catalog.py').read_bytes()).hexdigest())
    (work/'report.json').write_text(json.dumps(report,ensure_ascii=True,indent=2)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps(report),flush=True)


if __name__=='__main__':main()
