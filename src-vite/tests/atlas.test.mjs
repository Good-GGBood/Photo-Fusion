import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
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
