// Leaflet uses a 256 px world at zoom 0, the OSM vector archive uses 512.
export function atlasFrame(width,height,zoom,left,top,dpr) {
  const padX=Math.min(200,Math.ceil(width*.16))
  const padY=Math.min(170,Math.ceil(height*.18))
  const w=width+2*padX,h=height+2*padY
  const ratio=Math.min(dpr||1,2,4096/Math.max(w,h),Math.sqrt(6000000/(w*h)))
  const level=Math.max(0,Math.min(14,Math.floor(zoom)-1))
  const size=256*2**(zoom-level)
  const x=left-padX,y=top-padY
  const cells=[]
  for(let j=Math.max(0,Math.floor(y/size));j<Math.min(2**level,Math.ceil((y+h)/size));j++){
    for(let i=Math.floor(x/size);i<Math.ceil((x+w)/size);i++){
      const dx=(i+.5)*size-x-w/2,dy=(j+.5)*size-y-h/2
      cells.push({i,j,distance:dx*dx+dy*dy})
    }
  }
  cells.sort((a,b)=>a.distance-b.distance)
  return {x,y,w,h,ratio,zoom,size,level,cells}
}

// Group siblings by geographic parent. Only paint the missing quadrants,
// otherwise generalized roads and labels leak into adjacent detailed tiles.
export async function atlasTiles(frame,lookup,current) {
  const {level,size,cells}=frame
  const groups=new Map()
  let cursor=0,centerLevel=-1
  async function worker(){
    while(current() && cursor<cells.length){
      const index=cursor++
      const {i,j}=cells[index]
      for(let z=level;z>=0;z--){
        const k=2**(level-z),col=Math.floor(i/k),row=Math.floor(j/k)
        const layers=await lookup(z,((col%2**z)+2**z)%2**z,row)
        if(!current())return
        if(!layers)continue
        if(index===0)centerLevel=z
        const key=[z,col,row].join('/')
        let group=groups.get(key)
        if(!group){
          group={layers,level:z,size:size*k,x:col*size*k-frame.x,y:row*size*k-frame.y,clips:[]}
          groups.set(key,group)
        }
        group.clips.push({x:i*size-frame.x,y:j*size-frame.y,size})
        break
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(6,cells.length)},worker))
  return {tiles:[...groups.values()].sort((a,b)=>a.level-b.level||a.y-b.y||a.x-b.x),centerLevel}
}

// Preserve partial trackpad deltas. Leaflet's default rounding turns even
// one pixel into a full zoom step and its CSS animation drops rapid clicks.
export function atlasWheel() {
  let pending=0,last=-Infinity
  return (delta,now)=>{
    if(now-last>180 || delta*pending<0)pending=0
    last=now
    if(Math.abs(delta)>=40){
      pending=0
      return Math.sign(delta)*Math.min(3,Math.max(1,Math.round(Math.abs(delta)/120)))
    }
    pending+=delta
    const steps=Math.trunc(pending/60)
    if(!steps)return 0
    pending%=60
    return Math.max(-3,Math.min(3,steps))
  }
}

// Test coverage in world pixels, including the current pan offset. A cached
// view may be a useful temporary background even if its labels/controls will
// have to be recomputed at rest.
export function atlasCovers(frame,left,top,width,height,zoom){
  const scale=2**(zoom-frame.zoom)
  return frame.x*scale<=left && frame.y*scale<=top &&
    (frame.x+frame.w)*scale>=left+width && (frame.y+frame.h)*scale>=top+height
}

// One small, unlabelled overview for the first zoom-out. Three levels cover
// a full wheel event. Overscan lets the pointer stay away from the centre.
export function atlasOverview(left,top,width,height,zoom){
  // Large monitors use a coarser source level instead of more tile reads.
  const extra=Math.max(0,Math.ceil(Math.log2(Math.max(width/1100,height/760))))
  const z=Math.max(1,Math.min(12,Math.floor(zoom)-3-extra))
  const scale=2**(z-zoom)
  const span=Math.min(1.5,12*scale)
  const w=Math.ceil(width*span),h=Math.ceil(height*span)
  const frame=atlasFrame(w,h,z,Math.round((left+width/2)*scale-w/2),
    Math.round((top+height/2)*scale-h/2),1)
  frame.ratio=Math.min(frame.ratio,Math.sqrt(600000/(frame.w*frame.h)))
  return frame
}
