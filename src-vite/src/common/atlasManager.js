import { atlasRegions } from './atlasRegions.js'
import { atlasPackTools } from './atlasPack.js'

// Keep legacy nearby tiles untouched. Staged tiles are separate from the last complete edition.
export function atlasManager(L,map,options,box,button,local,redraw) {
  const tools=atlasPackTools(atlasRegions)
  const zh=options.zh!==false, tr=(cn,en)=>zh?cn:en
  const mb=n=>(n/1048576).toFixed(1)+' MB'
  const label=p=>p.name ? p.name+(p.mode==='streets'?tr(' · 中心街道',' · Streets'):tr(' · 概览',' · Overview'))
    : tr('周边','Nearby')+' '+p.center[1].toFixed(2)+', '+p.center[0].toFixed(2)
  let db,files=[],jobs=[],active=null,busy=false,paused=false,closed=false
  let current=null,lastCode=0,lastMode='streets',notice=''
  function storage() {
    if(!db)db=new Promise((resolve,reject)=>{
      const req=indexedDB.open('fusion-osm-v1',1)
      req.onupgradeneeded=()=>{for(const name of ['files','jobs','parts'])req.result.createObjectStore(name)}
      req.onsuccess=()=>resolve(req.result)
      req.onerror=()=>reject(req.error)
    })
    return db
  }
  async function transaction(names,write,fn) {
    const base=await storage()
    return new Promise((resolve,reject)=>{
      const tx=base.transaction(names,write?'readwrite':'readonly')
      const get=name=>tx.objectStore(name)
      let result
      tx.oncomplete=()=>resolve(result?.result)
      tx.onabort=()=>reject(tx.error)
      try {result=fn(get)} catch(e){tx.abort();reject(e)}
    })
  }
  const list=name=>transaction([name],false,get=>get(name).getAll())
  async function reload(){
    const [f,j]=await Promise.all([list('files'),list('jobs')])
    files=f.sort((a,b)=>b.date-a.date)
    jobs=j
    if(active && !files.some(row=>row.key===active.key))active=null
    for(const row of files) {
      row.reader=await tools.reader(row.blob)
    }
  }
  function inArea(row,c) {
    const [w,s,e,n]=row.p.extent
    return c.lat>=s&&c.lat<=n&&c.lng>=w&&c.lng<=e
  }
  function best() {
    const c=map.getCenter().wrap()
    const visible=files.filter(row=>inArea(row,c))
    return visible.find(row=>row.key===active?.key) || visible.sort((a,b)=>b.p.top-a.p.top)[0]
  }
  async function tile(z,x,y){
    const row=best()
    return row && z<=row.p.top ? row.reader.getZxy(z,x,y) : null
  }
  const panel=L.DomUtil.create('section','pf-atlas-panel')
  panel.setAttribute('role','dialog')
  panel.setAttribute('aria-label',tr('离线地图','Offline maps'))
  panel.style.cssText='position:absolute;bottom:52px;left:10px;z-index:1150;box-sizing:border-box;width:min(346px,calc(100% - 20px));max-height:calc(100% - 110px);overflow:auto;overscroll-behavior:contain;padding:16px;border-radius:18px;color:#203b35;background:#fffffffA;box-shadow:0 6px 28px #183f3833;font:14px/1.45 system-ui,sans-serif;display:none;text-align:left'
  map.getContainer().append(panel)
  L.DomEvent.disableClickPropagation(panel)
  L.DomEvent.disableScrollPropagation(panel)
  const close=()=>{panel.style.display='none';button.focus()}
  panel.onkeydown=e=>{e.stopPropagation();if(e.key==='Escape')close()}
  const el=(parent,tag,txt='',css='')=>{
    const node=document.createElement(tag)
    node.textContent=txt
    node.style.cssText=css
    parent.append(node)
    return node
  }
  const line=parent=>el(parent,'div','','display:flex;align-items:center;flex-wrap:wrap;gap:7px;margin:8px 0')
  const field='box-sizing:border-box;color:#203b35;background:#f3f7f6;border:1px solid #d8e4df;border-radius:10px;font:inherit;padding:9px;min-width:0;width:100%'
  const hint='font-size:12px;color:#596f69;margin:5px 0'
  const act=(parent,title,fn,kind='')=>{
    const b=el(parent,'button',title,'appearance:none;font:600 13px/1.35 system-ui;cursor:pointer;padding:10px;border:0;border-radius:10px;min-height:36px;'+
      (kind==='main'?'flex:1;background:#116657;color:white':kind==='danger'?'background:#fff1ed;color:#a63821':'background:#eaf4f0;color:#14594e'))
    b.type='button'
    b.onclick=async()=>{
      try{await fn()}catch{notice=tr('操作未完成，请检查空间或文件后重试。','Check free space or the file and retry.');render()}
    }
    return b
  }
  function selectFile(row) {
    active=row
    close()
    const [x,y]=row.p.center
    map.setView([y,x],Math.min(15,row.p.top+1),{animate:false})
    redraw()
  }
  const partialRange=k=>IDBKeyRange.bound([k,0],[k,1000])
  async function discard(k) {
    await transaction(['parts','jobs'],true,get=>{
      get('parts').delete(partialRange(k));get('jobs').delete(k)
    })
    await reload()
    render()
  }
  async function commit(p,edition,blob) {
    await transaction(['files','parts','jobs'],true,get=>{
      get('files').put({key:p.key,p,edition,blob,date:Date.now()},p.key)
      get('parts').delete(partialRange(p.key))
      get('jobs').delete(p.key)
    })
    await reload()
    active=files.find(row=>row.key===p.key)
  }
  async function source(edition) {
    if(edition && edition!==local.edition)throw Error('Edition changed')
    return {reader:local,edition:local.edition}
  }
  let progress
  function update() {
    const msg=current ? current.index+' / '+current.p.coords.length+' · '+mb(current.size) : tr('正在读取…','Reading…')
    if(progress)progress.textContent=paused?tr('正在暂停…','Pausing…'):msg
    button.textContent=paused?tr('正在暂停…','Pausing…'):msg
  }
  async function download(p,resume) {
    if(busy||closed)return
    busy=true;paused=false;notice='';current=resume||{key:p.key,p,edition:'',index:0,size:0}
    render();update()
    try{
      const info=await source(current.edition)
      current.edition=info.edition
      const tileCount=p.coords.length
      while(current.index<tileCount && !paused && !closed) {
        const start=current.index
        const values=await Promise.all(p.coords.slice(start,start+4).map(async c=>{
          const item=await info.reader.getZxy(...c)
          return item?.data || null
        }))
        if(closed)return
        const size=current.size+values.reduce((n,v)=>n+(v?.byteLength||0),0)
        if(size>tools.limit-16384)throw Error('size')
        const next={...current,index:start+values.length,size}
        await transaction(['jobs','parts'],true,get=>{
          values.forEach((v,i)=>get('parts').put(v,[p.key,start+i]))
          get('jobs').put(next,p.key)
        })
        current=next;update()
      }
      if(closed)return
      if(paused){notice=tr('已暂停，进度已保存在本机。','Paused. Progress saved.');return}
      const tiles=await transaction(['parts'],false,get=>get('parts').getAll(partialRange(p.key)))
      const blob=tools.encode(p,current.edition,tiles)
      await commit(p,current.edition,blob)
      notice=tr('已保存 ','Saved ')+label(p)+' · '+mb(blob.size)
      selectFile(active)
    }catch(e){
      // A completed scan without coverage must be re-read after installing the China file.
      if(e.message==='coverage')await discard(p.key)
      notice=e.message==='coverage'?tr('本机没有该区域的详细数据，请先安装全国地图包。','Install the China map for this area.'):paused?tr('已暂停','Paused'):e.message==='size'?tr('超过 96 MB，请改选较小范围。','Over 96 MB. Choose a smaller area.'):
        tr('制作未完成。可继续制作，旧版失效时请移除进度后重试。','Incomplete. Resume, or discard progress if this edition has expired.')
    }finally{
      busy=false;current=null
      if(!closed){await reload();render();redraw()}
    }
  }
  function ask(title,ok,action) {
    panel.replaceChildren()
    panel.scrollTop=0
    el(panel,'strong',title)
    const row=line(panel)
    act(row,tr('取消','Cancel'),render)
    act(row,ok,action,'main')
  }
  function confirm(p) {
    const job=jobs.find(j=>j.key===p.key)
    ask(label(p),job?tr('继续制作','Resume'):tr('确认制作','Create pack'),()=>download(p,job))
    const what=p.mode==='area'?tr('行政区外接矩形概览，不含全部街道。','Overview of the bounding box, not all streets.'):
      p.code?tr('提取市中心附近的街道，不覆盖整个行政区。','Streets around the city centre only.'):tr('提取地图中心附近的街道。','Streets near the map centre.')
    el(panel,'p',what+' Z'+p.top+' · '+p.coords.length+tr(' 个区块',' tiles'),hint)
    el(panel,'p',tr('使用本机 OpenStreetMap 数据制作区域包，可导出到另一台设备。单包上限 96 MB。','Creates a shareable region from local OpenStreetMap data. Limit 96 MB.'),hint)
  }
  async function importFile(file) {
    if(!file||busy)return
    try{
      const {p,edition}=await tools.decode(file)
      // Copy bytes so removing the original file cannot invalidate the stored pack.
      ask(tr('导入 ','Import ')+label(p)+' · '+edition+' · '+mb(file.size),
        files.concat(jobs).some(f=>f.key===p.key)?tr('替换已有区域','Replace area'):tr('确认导入','Import'),async()=>{
          const blob=new Blob([await file.arrayBuffer()])
          await tools.decode(blob)
          await commit(p,edition,blob)
          notice=tr('已导入 ','Imported ')+label(p)
          selectFile(active)
        })
    }catch{notice=tr('无法导入。请选择本应用导出的完整 .pfosm 文件。','Choose an intact .pfosm file exported by this app.');render()}
  }
  let transferring=false
  async function sendFile(blob,save) {
    if(transferring)return
    transferring=true
    try{
      const result=await options.transfer(blob,save)
      if(save)notice=result===-1?tr('已取消','Canceled'):tr('已导出地图包','Export complete')
    }catch{notice=tr('无法打开或导出地图包。','Could not open or save map.')}
    finally{transferring=false;if(!closed)render()}
  }
  function render(){
    if(closed || options.preview)return
    panel.replaceChildren()
    const header=line(panel)
    el(header,'b',tr('离线地图','Offline maps'),'font-size:18px;flex:1')
    act(header,tr('收起','Close'),close)
    if(notice)el(panel,'p',notice,'color:#925426;font-size:13px')
    if(busy){
      el(panel,'b',label(current.p))
      progress=el(panel,'div','',hint)
      act(line(panel),tr('暂停制作','Pause'),()=>{paused=true;update()})
      update()
      return
    }
    el(panel,'div',tr('本地制图 · OpenStreetMap','Local tiles · OpenStreetMap'),hint)
    if(options.install)act(line(panel),tr('安装全国地图包','Install China map'),async()=>{
      if(transferring)return
      transferring=true
      try{
        notice=tr('请选择 Photo-Fusion-China-20261227.mbtiles，安装需 2.7 GB 可用空间。','Choose the China .mbtiles file and allow space for a local copy.')
        render()
        const result=await options.install()
        notice=result?tr('全国地图已安装','China map installed'):''
        if(result){local.invalidate();redraw()}
      }catch{notice=tr('无法安装，请确认是本版本的全国地图包且空间充足。','Check the map version and available storage.')}
      finally{transferring=false;render()}
    })
    const input=el(panel,'input','',field)
    input.type='search'
    input.placeholder=tr('搜索省、市、区县','Search regions in Chinese')
    input.setAttribute('aria-label',input.placeholder)
    const choices=el(panel,'select','',field+';margin-top:6px')
    choices.setAttribute('aria-label',tr('选择区域','Area'))
    const modes=line(panel)
    const info=el(panel,'div','',hint)
    const calls=line(panel)
    function choose(){
      const code=Number(choices.value)
      lastCode=code
      const c=map.getCenter().wrap()
      if(!code)lastMode='streets'
      const p=tools.plan(code,lastMode,c.lng,clampLat(c.lat))
      modes.replaceChildren()
      if(code) {
        const change=(mode)=>{lastMode=mode;choose()}
        act(modes,tr('区域概览','Overview'),()=>change('area'),lastMode==='area'?'main':'')
        act(modes,tr('中心街道','Centre'),()=>change('streets'),lastMode==='streets'?'main':'')
      }
      info.textContent=(p.mode==='area'?tr('区域概览','Overview'):tr('中心周边街道','Local streets'))+' · Z'+p.top+' · '+p.coords.length+tr(' 个区块',' tiles')
      calls.replaceChildren()
      act(calls,tr('制作区域包','Create pack'),()=>confirm(p),'main')
      const picker=el(calls,'input')
      picker.type='file';picker.hidden=true
      picker.onchange=()=>{void importFile(picker.files[0]);picker.value=''}
      act(calls,tr('导入地图包','Import'),async()=>{
        if(!options.pick)return picker.click()
        if(transferring)return
        transferring=true
        try{await importFile(await options.pick())}
        catch{notice=tr('读取失败，请检查地图包和本机存储空间。','Cannot read the map. Check the file and available storage.');render()}
        finally{transferring=false}
      })
    }
    function filter(){
      const q=input.value.trim()
      choices.replaceChildren()
      if(!q)choices.add(new Option(tr('当前地图中心','Current map centre'),'0'))
      for(const [code,name] of atlasRegions){
        if(!q||name.includes(q)||String(code).startsWith(q)){
          const parent=code%10000?atlasRegions.find(r=>r[0]===Math.floor(code/10000)*10000)?.[1]:''
          choices.add(new Option(parent?parent+' · '+name:name,String(code)))
        }
      }
      if(!choices.length){
        info.textContent=tr('没有匹配的地区','No matches')
        calls.replaceChildren();modes.replaceChildren();return
      }
      if(!q)choices.value=String(lastCode)
      if(choices.selectedIndex<0)choices.selectedIndex=0
      choose()
    }
    input.oninput=filter
    choices.onchange=()=>{lastMode='area';choose()}
    filter()
    const saved=el(panel,'div','','border-top:1px solid #dce4e1;padding-top:10px;margin-top:12px')
    el(saved,'strong',tr('已保存在本机','On this device')+' · '+files.length)
    for (const j of jobs) {
      el(saved,'p',label(j.p)+' · '+j.index+'/'+j.p.coords.length,hint)
      const actions=line(saved)
      act(actions,tr('继续制作','Resume'),()=>download(j.p,j),'main')
      act(actions,tr('移除进度','Discard'),()=>ask(label(j.p),tr('确认移除','Discard'),()=>discard(j.key)),'danger')
    }
    for(const row of files){
      el(saved,'div',label(row.p),'font-weight:600;margin-top:9px')
      el(saved,'div',row.edition+' · '+mb(row.blob.size)+' · Z'+row.p.top,hint)
      const actions=line(saved)
      act(actions,tr('查看','View'),()=>selectFile(row),'main')
      act(actions,tr('更新','Update'),()=>confirm(row.p))
      if(options.transfer)act(actions,tr('导出','Export'),()=>sendFile(row.blob,true))
      act(actions,tr('删除','Delete'),()=>ask(label(row.p),tr('确认删除','Delete'),async()=>{
        await transaction(['files'],true,get=>get('files').delete(row.key))
        await reload();notice='';render();redraw()
      }),'danger')
    }
    el(saved,'p',tr('内置中国概览和西湖街道。旧格式地图包保留在原位置，需重新制作。','China overview and West Lake streets included. Older packs are preserved separately.'),hint)
    el(saved,'div','© OpenStreetMap contributors · ODbL',hint)
  }
  function clampLat(v){return Math.max(-85,Math.min(85,v))}
  const ready=reload().then(()=>{if(!closed)redraw()}).catch(()=>{notice=tr('本机存储不可用','Storage unavailable')})
  if(options.transfer)window.renderOfflineMap=async()=>{
    await ready
    if(!closed)await sendFile(best()?.blob||null,false)
  }
  button.onclick=async()=>{
    if(panel.style.display!=='none'){close();return}
    await ready
    if(closed)return
    render()
    panel.style.display='block'
    panel.scrollTop=0
  }
  map.once('unload',()=>{
    closed=true;paused=true;panel.remove()
    if(db)db.then(conn=>conn.close()).catch(()=>{})
  })
  return {tile,best,busy:()=>busy,closed:()=>closed}
}
