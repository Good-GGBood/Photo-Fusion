import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { atlasPackTools } from '../src/common/atlasPack.js'
import { atlasRegions } from '../src/common/atlasRegions.js'
const assets=new URL('../../mobile-client/apps/mobile/assets/',import.meta.url)
const scope={TextDecoder,TextEncoder,Uint8Array,ArrayBuffer,DataView,Blob,Response,DecompressionStream,console}
vm.runInNewContext(fs.readFileSync(new URL('maps/pmtiles.js.txt',assets),'utf8'),scope)
const pm=scope.pmtiles
const tools=atlasPackTools(pm,atlasRegions)
const reader=blob=>new pm.PMTiles({getKey:()=> 'test',getBytes:async(o,n)=>({data:await blob.slice(o,o+n).arrayBuffer()})})
const base=reader(new Blob([fs.readFileSync(new URL('atlas/base.pmtiles',assets))]))

test('province and city overview and street areas are bounded',()=>{
  assert.ok(atlasRegions.length>=400)
  assert.equal(new Set(atlasRegions.map(r=>r[0])).size,atlasRegions.length)
  for(const [code] of atlasRegions)for(const mode of ['area','streets']){
    const p=tools.plan(code,mode)
    assert.ok(p.coords.length<=480 && p.coords.length>1)
    assert.equal(new Set(p.coords.map(c=>pm.zxyToTileId(...c))).size,p.coords.length)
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
test('a self-contained PMTiles file round-trips through the official reader with real MVT data',async()=>{
  const p=tools.plan(0,'streets',120.153,30.254)
  const tiles=await Promise.all(p.coords.map(async c=>(await base.getZxy(...c))?.data ?? null))
  const pack=tools.encode(p,'20261226',tiles)
  assert.equal((await tools.decode(pack)).p.key,p.key)
  const file=reader(pack)
  assert.equal((await file.getHeader()).specVersion,3)
  for(let i=0;i<tiles.length;i++){
    const result=await file.getZxy(...p.coords[i])
    if(tiles[i])assert.deepEqual(new Uint8Array(result.data),new Uint8Array(tiles[i]))
    else assert.equal(result,undefined)
  }
  const bad=new Uint8Array(await pack.arrayBuffer())
  bad[bad.length-1]^=1
  await assert.rejects(tools.decode(new Blob([bad])))
  await assert.rejects(tools.decode(pack.slice(0,-3)))
  await assert.rejects(tools.decode(new Blob(['not map data'])))
  assert.throws(()=>tools.encode(p,'20261226',tiles.slice(1)))
})
test('native style has no remote endpoints or remote glyphs',()=>{
  const raw=fs.readFileSync(new URL('atlas/atlas-style.json',assets),'utf8')
  assert.doesNotMatch(raw,/https?:/i)
  const style=JSON.parse(raw)
  assert.equal(style.sources.local.url,'pmtiles://LOCAL_ARCHIVE')
  assert.ok(style.layers.some(x=>x['source-layer']==='places'))
})
