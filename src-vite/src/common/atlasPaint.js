import { paintOsm } from './osmCanvas.js'

// A tile id belongs to one successful read. Replacing a region pack always
// allocates new ids, even when the new file covers exactly the same cells.
export function atlasPainter(vector) {
  const decoded=new Map()
  function layers({id,data}){
    let value=decoded.get(id)
    if(value)decoded.delete(id)
    else{
      let bytes
      if(typeof data==='string'){
        const raw=atob(data)
        bytes=new Uint8Array(raw.length)
        for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
      }else bytes=new Uint8Array(data)
      if(bytes.length>2097152)throw Error('Invalid tile length')
      value=vector.decode(bytes)
    }
    decoded.set(id,value)
    if(decoded.size>48)decoded.delete(decoded.keys().next().value)
    return value
  }
  return (canvas,{tiles,zoom,w,h,viewport})=>{
    const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true})
    ctx.setTransform(canvas.width/w,0,0,canvas.height/h,0,0)
    paintOsm(ctx,tiles.map(tile=>({...tile,layers:layers(tile.layers)})),zoom,w,h,viewport)
  }
}

// A busy renderer holds one replaceable request. Never queue a whole wheel
// gesture behind an expensive city frame, even when reads finish out of order.
export function atlasPaintQueue(create){
  let worker,active,pending,timer,closed=false
  try{worker=create()}catch{ /* older WebViews use the local painter */ }
  function complete(bitmap){
    clearTimeout(timer)
    const finished=active
    active=null
    if(!closed&&finished&&finished.current())finished.resolve(bitmap)
    else{
      bitmap?.close()
      finished?.resolve(null)
    }
    if(pending){
      const next=pending
      pending=null
      send(next)
    }
  }
  function failed(){
    worker?.terminate()
    worker=null
    complete(null)
  }
  if(worker){
    worker.onmessage=event=>complete(event.data)
    worker.onmessageerror=failed
    worker.onerror=failed
  }
  function send(job){
    if(!worker||closed||!job.current())return job.resolve(null)
    active=job
    timer=setTimeout(failed,8000)
    try{worker.postMessage(job.data)}catch{failed()}
  }
  return {
    idle:()=>!!worker&&!closed&&!active&&!pending,
    render(data,current){
      return new Promise(resolve=>{
        const job={data,current,resolve}
        if(!active)return send(job)
        pending?.resolve(null)
        pending=job
      })
    },
    close(){
      closed=true
      pending?.resolve(null)
      pending=null
      failed()
    }
  }
}
