// Shared between desktop and Android. Reads never fetch internet tiles.
import { atlasManager } from './atlasManager.js'
import { atlasFrame, atlasTiles, atlasWheel } from './atlasZoom.js'
import { paintOsm } from './osmCanvas.js'

export function mountAtlas(L,map,vector,read,options={}) {
  const text=(cn,en)=>options.zh===false?en:cn
  const control=L.control({position:options.position||'bottomleft'})
  const box=L.DomUtil.create('div')
  const status=L.DomUtil.create('button','pf-offline',box)
  status.type='button'
  status.style.cssText='display:block;background:#fffffff5;color:#14594e;box-shadow:0 1px 6px #203d412e;border-radius:10px;border:0;padding:8px 10px;text-align:left;font:600 12px/1.45 system-ui,sans-serif;max-width:198px;cursor:pointer;margin:0'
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
  let closed=false,epoch=0,request=0,frame,canvas,reader
  const manager=atlasManager(L,map,options,box,status,local,()=>{
    local.invalidate()
    if(!closed)map.whenReady(schedule)
  })
  function lookup(z,x,y) {
    const k=[z,x,y].join('/')
    const hit=cache.get(k)
    if(hit){
      cache.delete(k)
      cache.set(k,hit)
      return hit
    }
    const task=(async()=>{
      const result=await manager.tile(z,x,y,reader)||await local.getZxy(z,x,y)
      return result ? vector.decode(new Uint8Array(result.data)) : null
    })()
    cache.set(k,task)
    task.catch(()=>{if(cache.get(k)===task)cache.delete(k)})
    if(cache.size>96)cache.delete(cache.keys().next().value)
    return task
  }

  // A frame has a world pixel origin at a particular zoom. Leaflet translates
  // the whole pane on pan. Only compensate for scale and a new layer origin.
  function align(){
    if(!frame)return
    const scale=map.getZoomScale(map.getZoom(),frame.zoom)
    const pos=L.point(frame.x,frame.y).multiplyBy(scale).subtract(map.getPixelOrigin())
    L.DomUtil.setTransform(canvas,pos,scale)
  }
  async function draw(ticket) {
    const current=()=>ticket===epoch&&!closed
    if(!current())return
    try {
      const {x:width,y:height}=map.getSize()
      if(!width||!height)return
      const source=manager.best()||null
      if(reader!==source){local.invalidate();reader=source}
      const origin=map.getPixelBounds().min
      const zoom=map.getZoom()
      const nextFrame=atlasFrame(width,height,zoom,origin.x,origin.y,window.devicePixelRatio)
      const {tiles,centerLevel}=await atlasTiles(nextFrame,lookup,current)
      if(!current()||zoom!==map.getZoom())return
      const {w,h,ratio,level}=nextFrame
      const next=L.DomUtil.create('canvas','pf-osm')
      next.width=Math.round(w*ratio);next.height=Math.round(h*ratio)
      next.style.cssText='position:absolute;pointer-events:none;transform-origin:0 0;width:'+w+'px;height:'+h+'px'
      const ctx=next.getContext('2d')
      ctx.scale(next.width/w,next.height/h)
      const x=origin.x-nextFrame.x,y=origin.y-nextFrame.y
      // DOM rectangles are in CSS pixels, as are label coordinates.
      const rect=container.getBoundingClientRect()
      const exclude=[]
      for(const node of container.querySelectorAll('.leaflet-marker-icon,.leaflet-control')){
        const r=node.getBoundingClientRect()
        if(!r.width||!r.height||r.right<rect.left||r.bottom<rect.top||r.left>rect.right||r.top>rect.bottom)continue
        exclude.push({x:x+r.left-rect.left,y:y+r.top-rect.top,w:r.width,h:r.height,
          pin:node.classList.contains('leaflet-marker-icon')})
      }
      // Host buttons live outside the Leaflet container.
      if(options.transfer&&options.pick)exclude.push({x:x+width-100,y,w:100,h:50})
      else exclude.push({x,y,w:116,h:48})
      paintOsm(ctx,tiles,zoom,w,h,{x,y,w:width,h:height,exclude})
      const prev=canvas
      frame=nextFrame
      canvas=next
      align()
      map.getPane('tilePane').appendChild(next)
      prev?.remove()
      if(!manager.busy())status.textContent=centerLevel<0?text('离线地图 · 暂无覆盖','Offline maps · No coverage'):
        centerLevel<level&&centerLevel<12?text('仅概览 · 管理离线地图','Overview only · Maps'):
        centerLevel>=12?text('● 离线地图 · 街道','● Offline maps · Streets'):text('离线地图 · 管理区域','Offline maps · Manage')
    }catch{
      if(current()){
        status.textContent=text('地图未能加载 · 重试','Map unavailable · Retry')
        options.error?.()
      }
    }
  }
  function cancel(){
    epoch++
    cancelAnimationFrame(request)
    request=0
  }
  function schedule(){
    cancel()
    const ticket=epoch
    request=requestAnimationFrame(()=>{request=0;void draw(ticket)})
  }
  let lastPan=0
  function onMove(){
    if(!frame||frame.zoom!==map.getZoom()||request||performance.now()-lastPan<140)return
    const {min,max}=map.getPixelBounds()
    if(min.x<frame.x+48||min.y<frame.y+48||max.x>frame.x+frame.w-48||max.y>frame.y+frame.h-48){
      lastPan=performance.now()
      schedule()
    }
  }
  const wheel=atlasWheel()
  const container=map.getContainer()
  function onWheel(event){
    if(!event.deltaY||event.shiftKey)return
    L.DomEvent.stop(event)
    const delta=event.deltaMode===0?-event.deltaY:L.DomEvent.getWheelDelta(event)
    const steps=wheel(delta,performance.now())
    if(!steps)return
    const zoom=Math.max(map.getMinZoom(),Math.min(map.getMaxZoom(),map.getZoom()+steps))
    if(zoom!==map.getZoom())map.setZoomAround(map.mouseEventToContainerPoint(event),zoom,{animate:false})
  }
  if(map.scrollWheelZoom.enabled()){
    map.scrollWheelZoom.disable()
    L.DomEvent.on(container,'wheel',onWheel)
  }
  function markersChanged(event){
    if(!closed&&event.layer instanceof L.Marker&&map.getZoom()!=null&&!request)schedule()
  }
  map.on('layeradd layerremove',markersChanged)
  map.on('movestart zoomstart',cancel)
  map.on('zoom viewreset',align)
  map.on('move',onMove)
  map.on('moveend resize',schedule)
  map.whenReady(schedule)
  map.once('unload',()=>{
    closed=true;cancel()
    L.DomEvent.off(container,'wheel',onWheel)
    map.off('layeradd layerremove',markersChanged)
    map.off('movestart zoomstart',cancel)
    map.off('zoom viewreset',align)
    map.off('move',onMove)
    map.off('moveend resize',schedule)
    cache.clear()
    canvas?.remove()
  })
}
