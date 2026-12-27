// Shared between the desktop Leaflet views and the Android WebView.
// Only a user gesture enables access to a public daily archive. Never pass
// a URL, photo id, filename, credential or exact GPS coordinate to the host.
import { atlasManager } from './atlasManager.js'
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
  let disposed = false, generation = 0, layer, level, database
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
  function archive(edition) {
    return new pmtiles.PMTiles({
      getKey: () => 'atlas-'+edition,
      async getBytes(offset,length) {
        if (disposed || (edition && !manager.busy())) throw Error('Map closed')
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
  let note = '', userMoved = false
  const interacted = () => {userMoved=true}
  map.getContainer().addEventListener('pointerdown',interacted)
  map.getContainer().addEventListener('wheel',interacted)
  const manager=atlasManager(L,map,pmtiles,options,box,status,archive,()=>{
    if(layer){map.removeLayer(layer);layer=null}
    map.whenReady(refresh)
  })
  const prompt = () => {
    if (manager.busy() || disposed) return
    status.textContent = note || (level===max ? text('● 离线地图 · 街道','● Offline maps · Streets')
      : text('离线地图 · 管理区域','Offline maps · Manage'))
  }
  const local = {
    async getZxy(z,x,y) {
      const installed = await manager.tile(z,x,y)
      if(installed)return installed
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
      let z = manager.best()?.p.top ?? max
      const localFine = await cached(key(...tile(center,z))).catch(()=>null)
      if (!localFine && !(await local.getZxy(...tile(center,z)))) {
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
    note=''
    refresh()
  }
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
