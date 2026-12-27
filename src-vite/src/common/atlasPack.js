// PMTiles v3, single root directory. Files contain only tiles and the public download extent.
export function atlasPackTools(pmtiles, regions) {
  const limit = 96 * 1048576
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v))
  function tile(x, y, z) {
    const n = 2 ** z
    const rad = clamp(y, -85, 85) * Math.PI / 180
    return [clamp(Math.floor((x + 180) * n / 360), 0, n-1),
      clamp(Math.floor((1 - Math.asinh(Math.tan(rad)) / Math.PI) * n / 2), 0, n-1)]
  }
  function plan(code, mode, x, y) {
    const region = regions.find(r => r[0] === code)
    if (code !== 0 && !region) throw Error('Unknown region')
    if (region) [, , x, y] = region
    if (![x,y].every(Number.isFinite) || Math.abs(x)>180 || Math.abs(y)>85) throw Error('Invalid location')
    const nearby = !region || mode === 'streets'
    // Only retain the tile centre, never a photo's exact coordinate.
    const [cx,cy] = tile(x,y,14)
    const lon = a => a / 16384 * 360 - 180
    const lat = a => Math.atan(Math.sinh(Math.PI*(1-2*a/16384))) * 180 / Math.PI
    const radius = region ? 4 : 1
    const extent = nearby
      ? [lon(Math.max(cx-radius,0)),lat(Math.min(cy+radius+1,16384)),lon(Math.min(cx+radius+1,16384)),lat(Math.max(cy-radius,0))]
      : region.slice(4)
    const center = nearby ? [lon(cx+.5),lat(cy+.5)] : [x,y]
    const coords = []
    let top = 0
    for (let z=0;z<=14;z++) {
      const [west,south,east,north]=extent
      const [left,up]=tile(west+1e-7,north-1e-7,z)
      const [right,down]=tile(east-1e-7,south+1e-7,z)
      const pad = nearby && z>=10 && z<14 ? 1 : 0
      if (coords.length + (right-left+1+2*pad)*(down-up+1+2*pad)>480) break
      const n=2**z
      for(let a=Math.max(0,left-pad);a<=Math.min(n-1,right+pad);a++)
        for(let b=Math.max(0,up-pad);b<=Math.min(n-1,down+pad);b++) coords.push([z,a,b])
      top=z
    }
    coords.sort((a,b)=>pmtiles.zxyToTileId(...a)-pmtiles.zxyToTileId(...b))
    const key=region ? code+'-'+(nearby?'city':'area') : 'local-'+cx+'-'+cy
    return {key,code,mode:nearby?'streets':'area',name:region?region[1]:'',center,extent,top,coords}
  }

  function checksum(data) {
    // CRC32 detects an incomplete or accidentally damaged transfer.
    const table=new Uint32Array(256)
    for(let i=0;i<256;i++) {
      let n=i
      for(let j=0;j<8;j++) n=n&1 ? 0xedb88320^(n>>>1) : n>>>1
      table[i]=n
    }
    let sum=-1
    for(let i=0;i<data.length;i++) sum=table[(sum^data[i])&255]^(sum>>>8)
    return (~sum)>>>0
  }
  function prefix(p,edition,lengths,crc) {
    const dir=[]
    function write(num) {
      while(num>=128){dir.push((num%128)+128);num=Math.floor(num/128)}
      dir.push(num)
    }
    const ids=p.coords.map(c=>pmtiles.zxyToTileId(...c)).filter((_,i)=>lengths[i])
    if(!ids.length || !p.coords.some((c,i)=>c[0]===p.top && lengths[i])) throw Error('No street data')
    write(ids.length)
    ids.forEach((id,i)=>write(id-(ids[i-1]||0)))
    ids.forEach(()=>write(1))
    lengths.filter(Boolean).forEach(write)
    ids.forEach((_,i)=>write(i?0:1))
    const meta=new TextEncoder().encode(JSON.stringify({
      name:p.name || 'Photo Fusion', attribution:'© OpenStreetMap contributors · Protomaps',
      vector_layers:['earth','landuse','landcover','water','roads','places','buildings','pois','boundaries'].map(id=>({id,fields:{}})),
      photoFusion:{version:1,code:p.code,mode:p.mode,center:p.center,edition,lengths,crc}
    }))
    const head=new Uint8Array(127+dir.length+meta.length)
    const v=new DataView(head.buffer)
    head.set(new TextEncoder().encode('PMTiles'));head[7]=3
    const size=lengths.reduce((a,b)=>a+b,0)
    ;[127,dir.length,127+dir.length,meta.length,head.length,0,head.length,size,ids.length,ids.length,ids.length]
      .forEach((n,i)=>v.setUint32(8+i*8,n,true))
    head.set([1,1,1,1,0,p.top],96)
    p.extent.forEach((x,i)=>v.setInt32(102+i*4,Math.round(x*1e7),true))
    head[118]=p.top
    p.center.forEach((x,i)=>v.setInt32(119+i*4,Math.round(x*1e7),true))
    head.set(dir,127);head.set(meta,127+dir.length)
    return head
  }
  function encode(p,edition,tiles) {
    if (tiles.length!==p.coords.length) throw Error('Missing tiles')
    const lengths=tiles.map(t=>t?.byteLength||0)
    const size=lengths.reduce((a,b)=>a+b,0)
    if(size>limit-16384 || lengths.some(n=>n>8*1048576)) throw Error('Area too large')
    const data=new Uint8Array(size)
    let pos=0
    tiles.forEach(t=>{if(t){data.set(new Uint8Array(t),pos);pos+=t.byteLength}})
    return new Blob([prefix(p,edition,lengths,checksum(data)),data],{type:'application/octet-stream'})
  }
  async function decode(blob) {
    if(blob.size<127 || blob.size>limit) throw Error('Invalid size')
    const raw=new Uint8Array(await blob.slice(0,16384).arrayBuffer())
    const view=new DataView(raw.buffer)
    const offset=view.getUint32(24,true), length=view.getUint32(32,true)
    if(offset<127 || offset+length>raw.length) throw Error('Invalid metadata')
    const m=JSON.parse(new TextDecoder().decode(raw.slice(offset,offset+length))).photoFusion
    if(!m || m.version!==1 || !/^\d{8}$/.test(m.edition) || !Array.isArray(m.center) ||
       m.center.length!==2 || !Array.isArray(m.lengths) ||
       !m.lengths.every(n=>Number.isInteger(n)&&n>=0&&n<=8*1048576)) throw Error('Invalid manifest')
    const p=plan(m.code,m.mode,...m.center)
    if(m.lengths.length!==p.coords.length || m.lengths.reduce((a,b)=>a+b,0)!==blob.size-offset-length)
      throw Error('Truncated package')
    // Inverse Mercator can differ by a few ULPs across JS engines. Match the
    // encoded centre after validating its tile, then compare all header bytes.
    if(!m.center.every((n,i)=>Number.isFinite(n) && Math.abs(n-p.center[i])<1e-9))
      throw Error('Invalid centre')
    const head=prefix({...p,center:m.center},m.edition,m.lengths,m.crc)
    if(head.length!==offset+length || !head.every((n,i)=>n===raw[i]) ||
       checksum(new Uint8Array(await blob.slice(head.length).arrayBuffer()))!==m.crc) throw Error('Damaged package')
    return {p,edition:m.edition}
  }
  return {plan,encode,decode,limit}
}
