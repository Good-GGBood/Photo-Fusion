// Shared between the desktop Leaflet views and the Android WebView.
// Only a user gesture enables access to a public daily archive. Never pass
// a URL, photo id, filename, credential or exact GPS coordinate to the host.
export function mountAtlas(L, map, pmtiles, protomapsL, read, options = {}) {
  const zh = options.zh !== false
  const text = (cn, en) => zh ? cn : en
  const max = 14
  const key = (z,x,y) => [z,x,y].join('/')
  const tile = (center,z) => {
    const p = map.project(center.wrap(),z).divideBy(256).floor()
    const n = 2**z
    return [z, (p.x+n)%n, Math.min(n-1, Math.max(0,p.y))]
  }
  let disposed = false, busy = false, generation = 0, layer, level, database
  const store = () => {
    if (!database) database = new Promise((resolve,reject) => {
      const req = indexedDB.open('photo-fusion-offline-v1', 1)
      req.onupgradeneeded = () => req.result.createObjectStore('tiles')
      req.onerror = () => reject(req.error)
      req.onsuccess = () => resolve(req.result)
    })
    return database
  }
  async function cached(k) {
    const db = await store()
    return new Promise((resolve,reject) => {
      const q = db.transaction('tiles').objectStore('tiles').get(k)
      q.onsuccess = () => resolve(q.result)
      q.onerror = () => reject(q.error)
    })
  }
  async function save(records) {
    const db = await store()
    return new Promise((resolve,reject) => {
      const tx = db.transaction('tiles','readwrite')
      tx.oncomplete = resolve
      tx.onabort = () => reject(tx.error)
      const tiles = tx.objectStore('tiles')
      for (const [k,bytes] of records) tiles.put(bytes,k)
    })
  }
  function archive(edition) {
    return new pmtiles.PMTiles({
      getKey: () => 'atlas-'+edition,
      async getBytes(offset,length) {
        if (disposed || (edition && !busy)) throw Error('Map closed')
        const result = await read(edition,offset,length)
        const data = typeof result === 'string' ? Uint8Array.from(atob(result), c=>c.charCodeAt(0)).buffer : result
        if (data.byteLength !== length) throw Error('Incomplete map block')
        return {data}
      }
    })
  }
  const base = archive('')
  const status = L.DomUtil.create('button')
  status.type = 'button'
  status.className = 'pf-offline'
  status.style.cssText='display:block;background:#fffffff5;color:#14594e;box-shadow:0 1px 6px #203d412e;border-radius:10px;border:0;padding:8px 11px;text-align:left;font:600 12px/1.45 system-ui,sans-serif;max-width:198px;cursor:pointer;margin:0'
  const control = L.control({position:options.position || 'topleft'})
  const box = L.DomUtil.create('div')
  box.style.cssText='margin:10px;clear:both'
  box.appendChild(status)
  control.onAdd = () => box
  L.DomEvent.disableClickPropagation(box)
  L.DomEvent.disableScrollPropagation(box)
  if (!options.preview) control.addTo(map)
  let note = '', confirm = false, lastMove = 0, userMoved = false
  const interacted = () => {userMoved=true}
  map.getContainer().addEventListener('pointerdown',interacted)
  map.getContainer().addEventListener('wheel',interacted)
  const prompt = () => {
    if (busy || disposed) return
    status.textContent = note || (confirm
      ? text('确认直连下载周边街道？','Download local streets directly?')
      : level === max ? text('● 离线地图 · 更新周边','● Offline · Refresh area')
      : map.getZoom() < 6 ? text('离线概览 · 放大选区','Offline overview · Zoom in')
      : text('↓ 下载周边离线地图','↓ Download this area'))
  }
  const local = {
    async getZxy(z,x,y) {
      const value = await cached(key(z,x,y)).catch(()=>null)
      if (value) return {data:value}
      return base.getZxy(z,x,y)
    }
  }
  function paint(available) {
    if (layer && available === level) return
    level=available
    if (layer) map.removeLayer(layer)
    layer=protomapsL.leafletLayer({
      url:local,flavor:'light',lang:'zh',maxDataZoom:Math.max(1,available),
      maxZoom:19,updateWhenIdle:true,keepBuffer:1,tileDelay:1,
      devicePixelRatio:Math.min(window.devicePixelRatio || 1,2),
      attribution:'© OpenStreetMap contributors · Protomaps'
    })
    for(const {dataLayer,symbolizer:s} of layer.paintRules) {
      if(dataLayer==='water') {
        if(s.fill) s.fill.str='#9fd4e5'
        if(s.color) s.color.str='#9fd4e5'
      }
      if(dataLayer==='buildings' && s.fill) s.fill.str='#e5dfd6'
      if(dataLayer==='earth' && s.fill) s.fill.str='#f4f1ea'
    }
    for(const r of layer.labelRules) {
      if(r.dataLayer==='roads' && r.symbolizer.fill) r.symbolizer.fill.str='#786e66'
      if(r.dataLayer==='water' && r.symbolizer.centered) {
        r.symbolizer = new protomapsL.CenteredTextSymbolizer({
          labelProps:['name:zh','name'],fill:'#175572',stroke:'#fff',width:1.6,
          font:'600 16px sans-serif',letterSpacing:2
        })
      }
    }
    const important = new Set(['park','museum','viewpoint','attraction','garden','nature_reserve','historic','memorial','zoo','national_park','gallery'])
    layer.labelRules.unshift({
      dataLayer:'pois',minzoom:14,
      filter:(_,f)=>important.has(f.props.kind) && (f.props.name||'').length<=10,
      symbolizer:new protomapsL.CenteredTextSymbolizer({
        labelProps:['name:zh','name'],fill:'#175b48',stroke:'#fff',width:2,
        font:map.getSize().x<600?'500 13px sans-serif':'500 14px sans-serif'
      })
    })
    layer.addTo(map)
  }
  async function refresh() {
    const ticket=++generation
    const center=map.getCenter()
    // Find the finest installed level for this location without any network request.
    try {
      let z = max
      const localFine = await cached(key(...tile(center,z))).catch(()=>null)
      if (!localFine && !(await base.getZxy(...tile(center,z)))) {
        z=Math.min(max-1, Math.max(1, Math.floor(map.getZoom())-1))
        for (; z>1; z--) {
          if (disposed || ticket!==generation) return
          if (await local.getZxy(...tile(center,z))) break
        }
      }
      if (disposed || ticket!==generation) return
      if (!userMoved && z<8 && map.getZoom()>z+3) {
        map.setZoom(z+2,{animate:false})
        return
      }
      paint(z)
      prompt()
    } catch {
      if (!disposed && ticket===generation) {
        note=text('地图未能加载 · 重试','Map unavailable · Retry')
        prompt()
        options.error?.()
      }
    }
  }
  function moved() {
    lastMove++
    note='';confirm=false
    refresh()
  }
  // A 3×3 group of level-14 tiles plus the surrounding context at each
  // parent level. The write commits as a single transaction after all reads.
  async function download() {
    if (busy || disposed) return
    if (!layer) {moved();return}
    if (map.getZoom()<6) {
      map.setZoomAround(map.getCenter(),Math.min(map.getZoom()+3,10))
      return
    }
    if (!confirm) {note='';confirm=true;prompt();return}
    confirm=false;busy=true;status.disabled=true
    const revision=lastMove, center=map.getCenter()
    const work=[]
    for (let z=3;z<=max;z++) {
      const [,x,y]=tile(center,z)
      const d=z>=11?1:0, n=2**z
      for(let a=-d;a<=d;a++) for(let b=-d;b<=d;b++)
        if (y+b>=0 && y+b<n) work.push([z,(x+a+n)%n,y+b])
    }
    const tasks=work.length, records=new Map()
    let size=0, completed=0
    const progress=()=>{status.textContent=text('正在下载 ','Saving ')+completed+' / '+tasks}
    progress()
    try {
      await store()
      let remote
      for(const day of [1,2,3,0]) {
        if (disposed) return
        const edition=new Date(Date.now()-day*86400000).toISOString().slice(0,10).replace(/-/g,'')
        const candidate=archive(edition)
        try {
          const h=await candidate.getHeader()
          if (h.specVersion===3 && h.maxZoom>=max && h.tileType===1) {remote=candidate;break}
        } catch { /* Daily builds rotate. Never mix editions within a download. */ }
      }
      if (!remote) throw Error('Map archive unavailable')
      let failed=false
      async function run() {
        while(work.length && !failed && !disposed) {
          const coords=work.pop()
          try {
            const item=await remote.getZxy(...coords)
            if (item) {
              size+=item.data.byteLength
              if (size>48*1024*1024) throw Error('Region too large')
              records.set(key(...coords),item.data)
            }
            completed++;progress()
          } catch { failed=true }
        }
      }
      await Promise.all([run(),run(),run(),run()])
      if (disposed) return
      if (failed || !records.has(key(...tile(center,max)))) throw Error('Incomplete area')
      await save(records)
      note=text('已离线保存 · ','Saved · ')+(size/1048576).toFixed(1)+' MB'
      if (layer) {map.removeLayer(layer);layer=null}
      if (lastMove===revision && map.getZoom()<13) {
        map.setZoom(14,{animate:false})
      }
    } catch {
      note=text('未完成 · 点此重试','Incomplete · Retry')
    } finally {
      busy=false;status.disabled=false
      if (!disposed) {
        if (lastMove!==revision) note=''
        refresh()
      }
    }
  }
  status.onclick=download
  map.on('moveend',moved)
  map.whenReady(refresh)
  map.once('unload',()=>{
    disposed=true
    map.off('moveend',moved)
    map.getContainer().removeEventListener('pointerdown',interacted)
    map.getContainer().removeEventListener('wheel',interacted)
    if (database) database.then(db=>db.close()).catch(()=>{})
  })
}
