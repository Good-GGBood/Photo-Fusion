// Shared between desktop and Android. Reads never fetch internet tiles.
import { atlasManager } from './atlasManager.js'
import { paintOsm } from './osmCanvas.js'

export function mountAtlas(L,map,vector,read,options={}) {
  const text=(cn,en)=>options.zh===false?en:cn
  const control=L.control({position:options.position||'bottomleft'})
  const box=L.DomUtil.create('div')
  const status=L.DomUtil.create('button','pf-offline',box)
  status.type='button'
  status.style.cssText='display:block;background:#fffffff5;color:#14594e;box-shadow:0 1px 6px #203d412e;border-radius:10px;border:0;padding:8px 11px;text-align:left;font:600 12px/1.45 system-ui,sans-serif;max-width:198px;cursor:pointer;margin:0'
  status.textContent=text('离线地图','Offline maps')
  control.onAdd=()=>box
  L.DomEvent.disableClickPropagation(box)
  L.DomEvent.disableScrollPropagation(box)
  if(!options.preview)control.addTo(map)
  const attribution='© <a href="'+(options.transfer && options.pick?'#copyright':'https://www.openstreetmap.org/copyright')+'">OpenStreetMap</a> contributors'
  map.attributionControl?.addAttribution(attribution)
  const cache=new Map()
  const local={
    edition:'20261227',
    invalidate:()=>cache.clear(),
    async getZxy(z,x,y) {
      const response=await read(z,x,y)
      const bytes=typeof response==='string'?Uint8Array.from(atob(response),v=>v.charCodeAt(0)):new Uint8Array(response)
      if(bytes.length>2097152)throw Error('Invalid tile length')
      return bytes.length?{data:bytes.buffer}:null
    }
  }
  let closed=false,epoch=0,timer,canvas
  const manager=atlasManager(L,map,options,box,status,local,()=>{
    local.invalidate()
    if(!closed)map.whenReady(schedule)
  })
  function lookup(z,x,y) {
    const n=2**z
    if(y<0||y>=n)return null
    x=((x%n)+n)%n
    const k=[z,x,y].join('/')
    if(!cache.has(k)){
      const task=(async()=>{
        const result=await manager.tile(z,x,y)||await local.getZxy(z,x,y)
        return result ? vector.decode(new Uint8Array(result.data)) : null
      })()
      cache.set(k,task)
      task.catch(()=>cache.delete(k))
      if(cache.size>84)cache.delete(cache.keys().next().value)
    }
    return cache.get(k)
  }
  async function draw(ticket) {
    if(ticket!==epoch||closed)return
    try {
      const {x:W,y:H}=map.getSize()
      if(!W||!H)return
      const zoom=map.getZoom()
      const origin=map.getPixelBounds().min
      let z=Math.min(14,Math.max(0,Math.floor(zoom)-1))
      const tasks=[]
      const size=256*2**(zoom-z)
      const left=Math.floor(origin.x/size),top=Math.floor(origin.y/size)
      const right=Math.floor((origin.x+W)/size),bottom=Math.floor((origin.y+H)/size)
      for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++){
        tasks.push((async()=>{
          // Enlarge only parent tiles from the same geographic area.
          for(let level=z;level>=Math.max(0,z-3);level--){
            if(ticket!==epoch||closed)return
            const k=2**(z-level),col=Math.floor(x/k),row=Math.floor(y/k)
            const layers=await lookup(level,col,row)
            if(layers)return {layers,level,size:size*k,x:col*size*k-origin.x,y:row*size*k-origin.y}
          }
        })())
      }
      const results=await Promise.all(tasks)
      if(ticket!==epoch||closed)return
      const tiles=Array.from(new Map(results.filter(Boolean).map(t=>[[t.level,t.x,t.y].join('/'),t])).values())
        .sort((a,b)=>a.level-b.level)
      if(!tiles.length && zoom>9 && !manager.best()){
        const center=map.getCenter()
        const pt=map.project(center,7).divideBy(256).floor()
        const overview=await lookup(7,pt.x,pt.y)
        if(ticket!==epoch||closed)return
        if(overview){map.setZoom(9,{animate:false});return}
      }
      const next=L.DomUtil.create('canvas','pf-osm leaflet-zoom-hide')
      const ratio=Math.min(window.devicePixelRatio||1,2)
      next.width=Math.round(W*ratio);next.height=Math.round(H*ratio)
      next.style.cssText='position:absolute;pointer-events:none;width:'+W+'px;height:'+H+'px'
      const ctx=next.getContext('2d')
      ctx.scale(ratio,ratio)
      paintOsm(ctx,tiles,zoom,W,H)
      L.DomUtil.setPosition(next,map.containerPointToLayerPoint([0,0]))
      map.getPane('tilePane').appendChild(next)
      canvas?.remove()
      canvas=next
      if(!manager.busy())status.textContent=!tiles.length?text('离线地图 · 暂无覆盖','Offline maps · No coverage'):
        tiles.some(t=>t.level>=12)?text('● 离线地图 · 街道','● Offline maps · Streets'):text('离线地图 · 管理区域','Offline maps · Manage')
    }catch{
      if(!closed && ticket===epoch){
        status.textContent=text('地图未能加载 · 重试','Map unavailable · Retry')
        options.error?.()
      }
    }
  }
  function schedule(){
    const ticket=++epoch
    clearTimeout(timer)
    timer=setTimeout(()=>draw(ticket),35)
  }
  map.on('moveend resize',schedule)
  map.whenReady(schedule)
  map.once('unload',()=>{
    closed=true;epoch++;clearTimeout(timer)
    map.off('moveend resize',schedule)
    cache.clear()
    canvas?.remove()
  })
}
