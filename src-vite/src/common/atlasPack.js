// Small transferable regions. The full OSM MBTiles database stays on disk.
export function atlasPackTools(regions) {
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
  function encode(p,edition,tiles) {
    if (!/^\d{8}$/.test(edition) || tiles.length!==p.coords.length) throw Error('Missing tiles')
    const lengths=tiles.map(t=>t?.byteLength||0)
    if(!lengths.some((n,i)=>n && p.coords[i][0]===p.top))throw Error('coverage')
    if(lengths.some(n=>n>2*1048576) || lengths.reduce((a,b)=>a+b,0)>limit-16384)throw Error('size')
    const meta=new TextEncoder().encode(JSON.stringify({edition,code:p.code,mode:p.mode,center:p.center,coords:p.coords,lengths}))
    if(meta.length>16368)throw Error('size')
    const bytes=new Uint8Array(16+meta.length+lengths.reduce((a,b)=>a+b,0))
    bytes.set(new TextEncoder().encode('PFOSM1\r\n'))
    const header=new DataView(bytes.buffer)
    header.setUint32(8,meta.length,true)
    bytes.set(meta,16)
    let pos=16+meta.length
    tiles.forEach((t,i)=>{if(t){bytes.set(new Uint8Array(t),pos);pos+=lengths[i]}})
    header.setUint32(12,checksum(bytes.subarray(16)),true)
    return new Blob([bytes],{type:'application/octet-stream'})
  }
  async function index(blob) {
    const data=new Uint8Array(await blob.slice(0,16384).arrayBuffer())
    const v=new DataView(data.buffer)
    const start=16+v.getUint32(8,true)
    if(new TextDecoder().decode(data.subarray(0,8))!=='PFOSM1\r\n'||start>data.length)throw Error('Invalid header')
    const meta=JSON.parse(new TextDecoder().decode(data.subarray(16,start)))
    return {meta,start,crc:v.getUint32(12,true)}
  }
  async function decode(blob) {
    if(blob.size<127 || blob.size>limit)throw Error('Invalid size')
    const {meta:m,start,crc}=await index(blob)
    if(!m||typeof m.edition!=='string'||!/^\d{8}$/.test(m.edition)||
      !Array.isArray(m.center)||m.center.length!==2||!Array.isArray(m.lengths)||
      !m.lengths.every(n=>Number.isInteger(n)&&n>=0&&n<=2*1048576))throw Error('Invalid manifest')
    const p=plan(m.code,m.mode,...m.center)
    if(p.mode!==m.mode||!m.center.every((n,i)=>Number.isFinite(n)&&Math.abs(n-p.center[i])<1e-9)||
      JSON.stringify(m.coords)!==JSON.stringify(p.coords)||m.lengths.length!==p.coords.length||
      !m.lengths.some((n,i)=>n&&p.coords[i][0]===p.top)||m.lengths.reduce((a,b)=>a+b,0)!==blob.size-start||
      checksum(new Uint8Array(await blob.slice(16).arrayBuffer()))!==crc)throw Error('Damaged package')
    return {p,edition:m.edition}
  }
  async function reader(blob) {
    const {meta,start}=await index(blob)
    const tiles=new Map()
    let pos=start
    meta.coords.forEach((c,i)=>{
      const len=meta.lengths[i]
      if(len)tiles.set(c.join('/'),[pos,pos+len])
      pos+=len
    })
    return {async getZxy(...coord){
      const span=tiles.get(coord.join('/'))
      return span ? {data:await blob.slice(...span).arrayBuffer()} : null
    }}
  }
  return {plan,encode,decode,reader,limit}
}
