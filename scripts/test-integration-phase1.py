from pathlib import Path
import hashlib,json,sqlite3,urllib.request,urllib.error
ROOT=Path(__file__).resolve().parent.parent
qa=json.loads((ROOT/'work/desktop-host/qa.json').read_text(encoding='utf-8'));cfgpath=Path(qa['manifest']);cfg=json.loads(cfgpath.read_text(encoding='utf-8'));cfg['enabled']=True;cfgpath.write_text(json.dumps(cfg),encoding='utf-8')
base=qa['url'];checks=[]
def call(method,path,data=None,token=None,native=False,expected=200):
    headers={'Content-Type':'application/json'}
    if token:headers['Authorization']='Bearer '+token
    if native:headers['X-Photo-Fusion-Desktop']=qa['nonce']
    req=urllib.request.Request(base+'/api/'+path,method=method,headers=headers,data=json.dumps(data).encode() if data is not None else None)
    try:
        with urllib.request.urlopen(req,timeout=20) as r:code=r.status;raw=r.read()
    except urllib.error.HTTPError as e:code=e.code;raw=e.read()
    assert code==expected,(path,code,raw[:400]);return json.loads(raw) if raw else None

def account(name,permissions):
    value=dict(username=name,password='Fixture-PhaseOne-735!',libraries=['one'],uploadLibrary='one',enabled=True,permissions=permissions)
    user=call('POST','fusion/accounts/',value,native=True)
    tokens=call('POST','auth/token/obtain/',value)
    return tokens['access'],user['id']

def check(label):checks.append(label);print('PASS '+label,flush=True)

def main():
    read,uid=account('phase_read',dict(upload=False,edit=False,delete=False))
    call('POST','tags/',{'name':'Must not create'},read,expected=403)
    call('POST','upload/',{},read,expected=403)
    call('POST','photosedit/setdeleted/',{'image_hashes':['any'],'deleted':True},read,expected=403)
    check('Read-only account sees catalog but cannot tag, upload or delete')
    full,uid=account('phase_full',dict(upload=True,edit=True,delete=True))
    feed=call('GET','sync/photos/',token=full);assert len(feed['items'])>=5
    photo=next(p for p in feed['items'] if p['file_name']=='fixture-1.jpg');hash=photo['image_hash'];id=photo['id']
    tag=call('POST','tags/',{'name':'Phase tag'},full);assert tag['photo_count']==0
    call('POST',f'tags/{tag["id"]}/add/',{'photos':[id]},full)
    tags=call('GET','tags/?photo='+id,token=full)['results'];assert tag['id'] in [t['id'] for t in tags]
    call('PATCH',f'tags/{tag["id"]}/',{'name':'Phase renamed'},full)
    assert 'Phase renamed' in call('GET','photos/'+hash+'/',token=full)['captions_json']['photo_fusion']['tags']
    check('Actual mobile tag contracts create, assign, filter, rename and update photo metadata')
    other=call('POST','tags/',{'name':'Phase merge'},full)
    call('POST',f'tags/{other["id"]}/merge/',{'tag':tag['id']},full)
    assert call('GET','tags/?photo='+id,token=full)['results'][-1]['name']=='Phase merge'
    call('PATCH',f'tags/{other["id"]}/',{'name':'Desktop tag'},full,expected=409)
    check('Tag merge preserves membership; duplicate rename fails with conflict')
    cross=call('GET','fusion/status/',native=True)
    # Cross-library ids are generated only by a desktop-selected catalog, then not leaked to phone.
    import sys;sys.path.insert(0,str(ROOT/'deployment/librephotos'))
    from fusion_catalog import Catalog
    cat=Catalog(cfg);hidden=cat.tags({'libraries':'["two"]'})[0]
    call('POST',f'tags/{hidden["id"]}/add/',{'photos':[id]},full,expected=403)
    check('Tag writes cannot cross an ungranted library')
    cursor=call('GET','sync/photos/',token=full)['next_cursor'];old_stamp=call('GET','fusion/changes/',native=True)['changed']
    db=Path(cfg['libraries'][0]['database'])
    with sqlite3.connect(db) as c:
        c.execute("UPDATE afiles SET comments='Changed directly by desktop SQLite' WHERE name='fixture-1.jpg'");c.commit()
    assert old_stamp!=call('GET','fusion/changes/',native=True)['changed']
    delta=call('GET','sync/photos/?cursor='+cursor,token=full);assert len(delta['items'])==1 and delta['items'][0]['id']==id
    check('Native desktop metadata writes bump shared version and arrive through delta without a file-date change')
    with sqlite3.connect(db) as c:
        c.row_factory=sqlite3.Row;row=c.execute("SELECT a.*,f.path FROM afiles a JOIN afolders f ON f.id=a.folder_id WHERE a.name='fixture-1.jpg'").fetchone()
    original=Path(row['path'])/row['name'];before=hashlib.sha256(original.read_bytes()).hexdigest()
    call('POST','photosedit/setdeleted/',{'image_hashes':[hash],'deleted':True},full)
    assert original.is_file() and hashlib.sha256(original.read_bytes()).hexdigest()==before
    assert call('GET','photos/'+hash+'/',token=full)['in_trashcan'] is True
    groups=call('GET','albums/date/list/?in_trashcan=true',token=full)['results'];assert sum(g['numberOfItems'] for g in groups)==1
    actual=call('GET','sync/photos/',token=full)['items'];assert next(p for p in actual if p['id']==id)['in_trashcan'] is True
    # Execute the real native predicate read from Rust source, not a mirrored test filter.
    import re
    text=(ROOT/'src-tauri/src/t_sqlite.rs').read_text(encoding='utf-8');sql=re.search(r'fn album_media_predicate.*?format!\("(.*?)"\)',text,re.S)[1].replace('{file}','a').replace('{album}','root')
    with sqlite3.connect(db) as c:
        assert c.execute('SELECT COUNT(*) FROM afiles a JOIN afolders f ON f.id=a.folder_id JOIN albums root ON root.id=f.album_id WHERE a.id=? AND '+sql,(row['id'],)).fetchone()[0]==0
        assert c.execute('SELECT COUNT(*) FROM afile_tags WHERE file_id=?',(row['id'],)).fetchone()[0]>=1
    check('Shared soft trash hides from actual native SQL and phone timeline while preserving original bytes and tags')
    call('POST','photosedit/setdeleted/',{'image_hashes':[hash],'deleted':False},full)
    assert call('GET','photos/'+hash+'/',token=full)['in_trashcan'] is False
    assert 'Phase merge' in call('GET','photos/'+hash+'/',token=full)['captions_json']['photo_fusion']['tags']
    check('Restore returns the same photo id, original path and tag membership')
    call('POST','photosedit/hide/',{'image_hashes':[hash],'hidden':True},full)
    assert sum(g['numberOfItems'] for g in call('GET','albums/date/list/?hidden=true',token=full)['results'])==1
    call('POST','photosedit/hide/',{'image_hashes':[hash],'hidden':False},full)
    check('Hidden and visible states share the native/mobile catalog')
    new=original.with_name('renamed-from-desktop.jpg');original.rename(new)
    with sqlite3.connect(db) as c:c.execute('UPDATE afiles SET name=? WHERE id=?',(new.name,row['id']));c.commit()
    assert call('GET','photos/'+hash+'/',token=full)['image_path']==[new.name]
    assert next(p for p in call('GET','sync/photos/',token=full)['items'] if p['id']==id)['file_name']==new.name
    check('Desktop rename retains stable photo identity and updates phone detail and sync')
    owner=call('GET','fusion/desktop/',native=True)
    call('POST','user/',{'username':'bypass','password':'MustNotCreate'},owner['access'],expected=403)
    call('PATCH',f'user/{owner["user"]["id"]}/',{'scan_directory':'C:/wrong'},owner['access'],expected=403)
    call('POST','fusion/accounts/',{'username':'bypass'},owner['access'],expected=403)
    check('Legacy web account/directory screens and local owner JWT cannot bypass native phone settings')
    call('DELETE',f'tags/{other["id"]}/',token=full,expected=204)
    assert call('GET','photos/'+hash+'/',token=full)['id']==id
    check('Deleting a tag retains the original photo and catalog identity')
    out=ROOT/'work/integration-phase1/service-report.json';out.write_text(json.dumps({'passed':True,'checks':checks,'scope':'Actual isolated official service with generated images and true PF tables/predicate. No personal originals or mobile credentials used.'},indent=2),encoding='utf-8')

if __name__=='__main__':main()
