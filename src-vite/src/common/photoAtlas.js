// Shared between desktop and Android. Reads never fetch internet tiles.
import { atlasManager } from './atlasManager.js'
import { atlasFrame, atlasTiles, atlasWheel, atlasCovers, atlasOverview } from './atlasZoom.js'
import { atlasPaintQueue, atlasPainter } from './atlasPaint.js'
import { atlasWorker, useBitmapRenderer } from './atlasWorker.js'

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
  const queue=atlasPaintQueue(atlasWorker)
  const paintLocal=atlasPainter(vector)
  const recent=new Map()
  let tileId=0,revision=0,activeKey='',settle=0
  let displayed,overview,idleTimer
  function invalidate(){
    clearTimeout(idleTimer)
    overview=null
    revision++
    cache.clear()
    recent.clear()
    activeKey=''
  }
  const local={
    edition:'20261227',
    invalidate,
    async getZxy(z,x,y,painting=false) {
      const response=await read(z,x,y)
      if(typeof response==='string'){
        if(response.length>2796204)throw Error('Invalid tile length')
        if(!response)return null
        // The worker decodes map requests. The offline pack writer still
        // requires binary payloads for byte accounting and export.
        if(painting)return {data:response}
        const raw=atob(response)
        if(raw.length>2097152)throw Error('Invalid tile length')
        const bytes=new Uint8Array(raw.length)
        for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
        return {data:bytes.buffer}
      }
      const bytes=new Uint8Array(response)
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
      const result=await manager.tile(z,x,y,reader)||await local.getZxy(z,x,y,true)
      return result ? {id:++tileId,data:result.data} : null
    })()
    cache.set(k,task)
    task.catch(()=>{if(cache.get(k)===task)cache.delete(k)})
    if(cache.size>96)cache.delete(cache.keys().next().value)
    return task
  }

  // A frame has a world pixel origin at a particular zoom. Leaflet translates
  // the whole pane on pan. Only compensate for scale and a new layer origin.
  function present(grid,node){
    const scale=map.getZoomScale(map.getZoom(),grid.zoom)
    const pos=L.point(grid.x,grid.y).multiplyBy(scale).subtract(map.getPixelOrigin())
    L.DomUtil.setTransform(node,pos,scale)
    if(displayed!==node){
      map.getPane('tilePane').appendChild(node)
      displayed?.remove()
      displayed=node
    }
  }
  function align(){
    if(!frame)return
    const zoom=map.getZoom()
    const {x:left,y:top}=map.getPixelBounds().min
    const {x:w,y:h}=map.getSize()
    const covers=grid=>atlasCovers(grid,left,top,w,h,zoom)
    let best=covers(frame)?{nextFrame:frame,next:canvas}:null
    for(const view of recent.values()){
      if((!best||Math.abs(view.nextFrame.zoom-zoom)<Math.abs(best.nextFrame.zoom-zoom))&&covers(view.nextFrame))best=view
    }
    if(!best&&overview&&covers(overview.nextFrame))best=overview
    // Only change what is presented. The committed key still describes
    // the last fully labelled frame, so a preview never blocks a redraw.
    if(best)present(best.nextFrame,best.next)
    else present(frame,canvas)
  }
  function surface(nextFrame,data,bitmap){
    const {w,h}=nextFrame
    const next=L.DomUtil.create('canvas','pf-osm')
    next.width=data.px;next.height=data.py
    next.style.cssText='position:absolute;pointer-events:none;transform-origin:0 0;width:'+w+'px;height:'+h+'px;will-change:transform'
    if(bitmap){
      const target=useBitmapRenderer&&next.getContext('bitmaprenderer')
      if(target)target.transferFromImageBitmap(bitmap)
      else{
        next.getContext('2d').drawImage(bitmap,0,0)
        bitmap.close()
      }
    }else paintLocal(next,data)
    return next
  }
  function prepareOverview(){
    clearTimeout(idleTimer)
    if(options.preview||!queue.idle()||!frame||frame.zoom<=1)return
    const ticket=epoch,source=revision
    const current=()=>ticket===epoch&&source===revision&&!closed
    idleTimer=setTimeout(async()=>{
      if(!current()||!queue.idle()||manager.busy())return
      try{
        const {x:left,y:top}=map.getPixelBounds().min
        const {x:width,y:height}=map.getSize()
        if(!width||!height)return
        const grid=atlasOverview(left,top,width,height,map.getZoom())
        const covers=view=>atlasCovers(view.nextFrame,grid.x+grid.w*.1,grid.y+grid.h*.1,
          grid.w*.8,grid.h*.8,grid.zoom)
        if((overview&&covers(overview))||[...recent.values()].some(covers)||grid.cells.length>24)return
        const {tiles,centerLevel}=await atlasTiles(grid,lookup,current)
        if(!current()||!queue.idle()||centerLevel<0)return
        const {zoom,w,h,ratio}=grid
        const data={tiles,zoom,w,h,px:Math.floor(w*ratio),py:Math.floor(h*ratio),viewport:{overview:true}}
        const bitmap=await queue.render(data,current)
        if(!bitmap)return
        if(!current()){bitmap.close();return}
        overview={nextFrame:grid,next:surface(grid,data,bitmap)}
      }catch{ /* Optional overview. A missing region must not replace the active map. */ }
    },950)
  }
  // Keep a few recently visited views for reversals. Limit by pixels as
  // well as count: large desktop windows can cost several MiB per canvas.
  function show(key,view){
    const {nextFrame,next,centerLevel}=view
    frame=nextFrame
    canvas=next
    activeKey=key
    present(frame,canvas)
    recent.delete(key)
    recent.set(key,view)
    let pixels=0,count=0
    for(const [id,{next:c}] of [...recent].reverse()){
      pixels+=c.width*c.height
      if(pixels>6500000||++count>5)recent.delete(id)
    }
    prepareOverview()
    if(!manager.busy())status.textContent=centerLevel<0?text('离线地图 · 暂无覆盖','Offline maps · No coverage'):
      centerLevel<frame.level&&centerLevel<12?text('仅概览 · 管理离线地图','Overview only · Maps'):
      centerLevel>=12?text('● 离线地图 · 街道','● Offline maps · Streets'):text('离线地图 · 管理区域','Offline maps · Manage')
  }
  async function draw(ticket,quiet=false) {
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
      const {w,h,ratio}=nextFrame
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
      const key=JSON.stringify([revision,zoom,width,height,origin.x,origin.y,ratio,exclude])
      if(activeKey===key){
        present(frame,canvas)
        prepareOverview()
        return
      }
      const hit=recent.get(key)
      if(hit)return show(key,hit)
      if(!quiet&&frame&&zoom!==frame.zoom){
        // A pinch already has a final moveend. Coalesce wheel/button bursts
        // and avoid starting the expensive levels we are passing through.
        settle=setTimeout(()=>{void draw(ticket,true)},zoom<frame.zoom?22:78)
        return
      }
      const {tiles,centerLevel}=await atlasTiles(nextFrame,lookup,current)
      if(!current()||zoom!==map.getZoom())return
      const data={tiles,zoom,w,h,px:Math.round(w*ratio),py:Math.round(h*ratio),viewport:{x,y,w:width,h:height,exclude}}
      const bitmap=await queue.render(data,current)
      if(!current()||zoom!==map.getZoom()){
        bitmap?.close()
        return
      }
      const next=surface(nextFrame,data,bitmap)
      show(key,{nextFrame,next,centerLevel})
    }catch{
      if(current()){
        status.textContent=text('地图未能加载 · 重试','Map unavailable · Retry')
        options.error?.()
      }
    }
  }
  function cancel(){
    epoch++
    clearTimeout(idleTimer)
    clearTimeout(settle)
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
    queue.close()
    invalidate()
    displayed?.remove()
  })
}
