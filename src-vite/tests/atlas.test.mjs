import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { atlasPaintQueue, atlasPainter } from '../src/common/atlasPaint.js'
import { paintOsm, placeAtZoom, roadAtZoom } from '../src/common/osmCanvas.js'
import { mapCamera } from '../src/common/mapCamera.js'
import { atlasFrame, atlasTiles, atlasWheel, atlasCovers, atlasOverview } from '../src/common/atlasZoom.js'
import { atlasVendor } from '../src/common/atlas-vendor.generated.js'
import { atlasPackTools } from '../src/common/atlasPack.js'
import { atlasRegions } from '../src/common/atlasRegions.js'
const assets=new URL('../../mobile-client/apps/mobile/assets/',import.meta.url)
const tools=atlasPackTools(atlasRegions)
const db=new DatabaseSync(new URL('atlas/base.mbtiles',assets),{readOnly:true})
const lookup=db.prepare('SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?')
function load(z,x,y) {
  const bytes=lookup.get(z,x,2**z-1-y)?.tile_data
  return bytes ? Uint8Array.from(bytes).buffer : null
}
test.after(()=>db.close())
test('the small local archive has working ocean, Chinese labels and streets',()=>{
  assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok')
  const {decode}=atlasVendor()
  assert.ok(decode(new Uint8Array(load(0,0,0))).ocean)
  const p=tools.plan(0,'streets',120.153,30.254)
  const labels=new Set()
  for(const [z,x,y] of p.coords){
    if(z!==14)continue
    const tile=load(z,x,y)
    if(!tile)continue
    const {roads,lakes}=decode(new Uint8Array(tile))
    for(const layer of [roads,lakes]){
      for(let i=0;i<(layer?.length||0);i++)labels.add(layer.feature(i).properties.name)
    }
  }
  assert.ok(labels.has('西湖'))
  assert.ok([...labels].some(s=>s?.includes('路')))
  assert.throws(()=>decode(new Uint8Array([1,2,3])))
})

test('province and city overview and street areas are bounded',()=>{
  assert.ok(atlasRegions.length>=400)
  assert.equal(new Set(atlasRegions.map(r=>r[0])).size,atlasRegions.length)
  for(const [code] of atlasRegions)for(const mode of ['area','streets']){
    const p=tools.plan(code,mode)
    assert.ok(p.coords.length<=480 && p.coords.length>1)
    assert.equal(new Set(p.coords.map(c=>c.join('/'))).size,p.coords.length)
    if(mode==='streets')assert.equal(p.top,14)
  }
  assert.throws(()=>tools.plan(0,'streets',Infinity,32))
})
test('nearby location is snapped to a public tile, including at the dateline',()=>{
  for(const lon of [-180,180,120.153]){
    const p=tools.plan(0,'streets',lon,30.254)
    assert.notEqual(p.center[0],lon)
    assert.deepEqual(p,tools.plan(0,p.mode,...p.center))
  }
})
test('regional files round-trip the actual OSM vectors and reject tampering',async()=>{
  const p=tools.plan(0,'streets',120.153,30.254)
  const tiles=p.coords.map(c=>load(...c))
  const pack=tools.encode(p,'20261227',tiles)
  assert.equal((await tools.decode(pack)).p.key,p.key)
  const file=await tools.reader(pack)
  for(let i=0;i<tiles.length;i++){
    const result=await file.getZxy(...p.coords[i])
    if(tiles[i])assert.deepEqual(new Uint8Array(result.data),new Uint8Array(tiles[i]))
    else assert.equal(result,null)
  }
  const bad=new Uint8Array(await pack.arrayBuffer())
  bad[bad.length-1]^=1
  await assert.rejects(tools.decode(new Blob([bad])))
  await assert.rejects(tools.decode(pack.slice(0,-3)))
  await assert.rejects(tools.decode(new Blob(['not map data'])))
  assert.throws(()=>tools.encode(p,'20261227',tiles.slice(1)))
})
test('native style has no remote endpoints or remote glyphs',()=>{
  const raw=fs.readFileSync(new URL('atlas/atlas-style.json',assets),'utf8')
  assert.doesNotMatch(raw,/https?:/i)
  const style=JSON.parse(raw)
  assert.equal(style.sources.local.url,'mbtiles://LOCAL_ARCHIVE')
  assert.ok(style.layers.some(x=>x['source-layer']==='places'))
})

test('trackpad accumulates small deltas and reverses without carrying old motion',()=>{
  const step=atlasWheel()
  assert.deepEqual([1,2,3,4].map(t=>step(120,t)),[1,1,1,1])
  assert.deepEqual([15,15,15,-15,-15,-15,-15].map((d,i)=>step(d,8+i)),[0,0,0,0,0,0,-1])
  assert.equal(step(32,100),0)
  assert.equal(step(32,400),0)
  assert.equal(step(-12000,401),-3)
})
test('continuous overzoom keeps the requested camera and bounds bitmap use',()=>{
  for(const zoom of [1,7.4,12,15,19]){
    const f=atlasFrame(3840,2160,zoom,400,120,3)
    assert.equal(f.zoom,zoom)
    assert.ok(f.w*f.h*f.ratio**2<=6000001 && f.w*f.ratio<=4096)
    assert.ok(f.x<400 && f.y<120 && f.x+f.w>4240 && f.y+f.h>2280)
    assert.equal(f.size*2**f.level,256*2**zoom)
  }
})
test('Beijing without the China pack stays at zoom 15 with matching overview tiles',async()=>{
  const z=15,n=256*2**z
  const x=(116.398+180)/360*n
  const y=(1-Math.asinh(Math.tan(39.907*Math.PI/180))/Math.PI)*n/2
  const f=atlasFrame(900,600,z,x-450,y-300,2)
  const {tiles,centerLevel}=await atlasTiles(f,load,()=>true)
  assert.equal(centerLevel,7)
  assert.equal(f.zoom,15)
  assert.ok(tiles.length<f.cells.length)
  assert.equal(tiles.flatMap(t=>t.clips).length,f.cells.length)
  assert.ok(tiles.every(t=>t.size===256*2**(z-t.level)))
})
test('fallback excludes adjacent streets and stops after invalidation',async()=>{
  const f=atlasFrame(380,300,15,256,256,1)
  const {i,j}=f.cells[0]
  const {tiles}=await atlasTiles(f,(z,x,y)=>z===13||x===i&&y===j?{}:null,()=>true)
  const streets=tiles.find(t=>t.level===14)
  assert.ok(streets)
  for(const tile of tiles.filter(t=>t.level===13)){
    assert.ok(tile.clips.every(r=>r.x!==streets.x||r.y!==streets.y))
  }
  let active=true,reads=0
  const stale=await atlasTiles(f,async()=>{reads++;active=false;return {}},()=>active)
  assert.equal(reads,1)
  assert.deepEqual(stale.tiles,[])
})

test('album refresh and ordering never undo the user camera',()=>{
  const camera=mapCamera()
  const props={querySource:'query',queryParams:{tagId:4,sortOrder:1,randomSeed:10}}
  assert.equal(camera.request(props)(10),'fit')
  camera.moved()
  props.queryParams={randomSeed:9999,sortOrder:2,tagId:4}
  assert.equal(camera.request(props)(14),'keep')
  props.queryParams.tagId=5
  assert.equal(camera.request(props)(20),'fit')
  const stale=camera.request({...props,collectionId:10})
  camera.moved()
  assert.equal(stale(30),'keep')
  assert.equal(camera.request({...props,restoreView:{zoom:12}})(20),'restore')
})
test('first pins become visible while reordered search matches keep the current zoom',()=>{
  const camera=mapCamera()
  const props={querySource:'search',fileIds:[3,20]}
  assert.equal(camera.request(props)(0),'fit')
  assert.equal(camera.request(props)(2),'fit')
  props.fileIds.reverse()
  assert.equal(camera.request(props)(2),'keep')
  props.fileIds.push(40)
  assert.equal(camera.request(props)(3),'fit')
})

test('regional maps delay local roads and county seats until there is room',()=>{
  assert.ok(placeAtZoom('贵阳市','city',6)>placeAtZoom('乐业县','city',6))
  assert.equal(placeAtZoom('南丹县','city',8),0)
  assert.ok(placeAtZoom('南丹县','city',9)>0)
  assert.equal(placeAtZoom('西湖街道','city',6),0)
  for(const [kind,z] of Object.entries({motorway:6,trunk:7,primary:9,secondary:11,tertiary:12,residential:13})){
    assert.equal(roadAtZoom(kind,z-1),false)
    assert.equal(roadAtZoom(kind,z),true)
  }
  const style=JSON.parse(fs.readFileSync(new URL('atlas/atlas-style.json',assets),'utf8'))
  for(const layer of style.layers.filter(l=>l.id.startsWith('region-'))){
    const kind=layer.id.slice(7)
    assert.equal(roadAtZoom(kind,layer.minzoom),false)
    assert.equal(roadAtZoom(kind,layer.minzoom+1),true)
    assert.equal(layer.maxzoom,12)
  }
})

test('small maps keep text out of the frame edges, pins and UI in padded canvas coordinates',()=>{
  const drawn=[]
  let point
  const ctx=new Proxy({
    measureText:name=>({width:name.length*13}),
    translate:(x,y)=>{point=[x,y]},
    fillText:name=>drawn.push({name,point}),
  },{get:(target,k)=>target[k]??(()=>{})})
  const features=[
    ['乐业县',240,170],['清镇市',257,119],['贵阳市',270,120],['百色市',160,160],
    ['百色市',310,280],['河池市',490,150],['钦州市',410,316],['兴义市',122,103],
  ]
  const places={extent:512,length:features.length,feature(i){
    const [name,x,y]=features[i]
    return {type:1,properties:{kind:'city',name},loadGeometry:()=>[[{x,y}]]}
  }}
  const exclude=[{x:250,y:100,w:40,h:40,pin:true},{x:100,y:80,w:50,h:80}]
  paintOsm(ctx,[{x:0,y:0,layers:{places},size:512}],6,616,400,{x:100,y:80,w:390,h:240,exclude})
  assert.deepEqual(drawn.map(l=>l.name).sort(),['百色市','贵阳市'].sort())
  const [cx]=drawn.find(l=>l.name==='贵阳市').point
  assert.ok(cx>310||cx<230)
})

test('painting keeps only the latest pending view and releases stale bitmaps',async()=>{
  const sent=[]
  let closed=0,stopped=0,epoch=0
  const bitmap={close:()=>closed++}
  const worker={postMessage:id=>sent.push(id),terminate:()=>stopped++}
  const queue=atlasPaintQueue(()=>worker)
  const draw=id=>{epoch=id;return queue.render(id,()=>epoch===id)}
  const a=draw(1),b=draw(2),c=draw(3)
  assert.equal(await b,null)
  worker.onmessage({data:bitmap})
  assert.equal(await a,null)
  assert.deepEqual(sent,[1,3])
  assert.equal(closed,1)
  worker.onmessage({data:bitmap})
  assert.equal(await c,bitmap)
  const d=draw(4),e=draw(5)
  queue.close()
  assert.deepEqual(await Promise.all([d,e]),[null,null])
  assert.equal(stopped,1)
  worker.onmessage({data:bitmap})
  assert.equal(closed,2)
})

test('the local renderer works when Web Workers are blocked or fail',async()=>{
  const unavailable=atlasPaintQueue(()=>{throw Error('denied')})
  assert.equal(await unavailable.render({},()=>true),null)
  unavailable.close()
  const w={postMessage(){},terminate(){}}
  const tasks=atlasPaintQueue(()=>w)
  const first=tasks.render({},()=>true)
  const second=tasks.render({},()=>true)
  w.onerror()
  assert.deepEqual(await Promise.all([first,second]),[null,null])
  assert.equal(await tasks.render({},()=>true),null)
  tasks.close()
})

test('decoded tile cache distinguishes new data at the same coordinates',()=>{
  const received=[]
  const paint=atlasPainter({decode:bytes=>{received.push([...bytes]);return {}}})
  const canvas={width:10,height:10,getContext:()=>new Proxy({},{get:()=>()=>{}})}
  const render=(id,data)=>paint(canvas,{tiles:[{layers:{id,data},x:0,y:0,size:10}],zoom:8,w:10,h:10})
  render(0,'AAEC')
  render(0,'AAEC')
  render(1,new Uint8Array([4,5,6]).buffer)
  assert.deepEqual(received,[[0,1,2],[4,5,6]])
  assert.throws(()=>render(2,new ArrayBuffer(2097153)))
})

test('partial tiles drop distant geometry but retain crossing lines and wide caps',()=>{
  const strokes=[]
  let y
  const ctx=new Proxy({
    moveTo:(_x,lineY)=>{y=lineY},
    stroke:()=>strokes.push(y),
  },{get:(target,k)=>target[k]??(()=>{})})
  const paths=[
    [[0,10],[40,10]],   // entire path left of the canvas
    [[0,20],[500,20]],  // both ends outside, line crosses the viewport
    [[64,30],[99,30]],  // centreline outside, cap can still touch
    [[401,40],[480,40]],
    [[0,50],[20,50]],
  ]
  const roads={extent:512,length:paths.length,feature(i){
    const point=([x,y])=>({x,y})
    return {type:2,properties:{kind:'motorway'},loadGeometry:()=>i===4
      ?[paths[i].map(point),[{x:120,y:55},{x:200,y:55}]]:[paths[i].map(point)]}
  }}
  paintOsm(ctx,[{x:-100,y:0,layers:{roads},size:512}],19,256,100)
  assert.deepEqual([...new Set(strokes)],[20,30,55])
})

test('zoom-out overview covers off-centre wheel anchor and stays within its pixel budget',()=>{
  for(const [w,h,z] of [[780,480,6],[360,401,13],[920,584,15],[1240,610,19],[1920,1080,13],[3840,2160,17]]){
    const left=4512,top=3852
    const preview=atlasOverview(left,top,w,h,z)
    assert.ok(Math.floor(preview.w*preview.ratio)*Math.floor(preview.h*preview.ratio)<=600000)
    for(const px of [0,w/2,w])for(const py of [0,h/2,h]){
      for(const steps of [1,2,3]){
        const d=2**steps
        assert.ok(atlasCovers(preview,(left+px)/d-px,(top+py)/d-py,w,h,z-steps))
      }
    }
    assert.ok(!atlasCovers(preview,1e8,1e8,w,h,z))
  }
})

test('an overview does not paint place names at the wrong scale',()=>{
  const ctx=new Proxy({},{get:()=>()=>{}})
  const places={extent:512,length:1,feature(){throw Error('Unexpected label query')}}
  paintOsm(ctx,[{x:0,y:0,layers:{places},size:512}],6,300,200,{overview:true})
})
