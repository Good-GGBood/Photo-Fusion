import { atlasPainter } from './atlasPaint.js'
import { atlasVendor } from './atlas-vendor.generated.js'

const paint=atlasPainter(atlasVendor())
let surface
self.onmessage=({data})=>{
  try{
    if(!surface||surface.width!==data.px||surface.height!==data.py)
      surface=new OffscreenCanvas(data.px,data.py)
    paint(surface,data)
    const bitmap=surface.transferToImageBitmap()
    self.postMessage(bitmap,[bitmap])
  }catch{
    // A malformed tile or unsupported canvas must not leave the UI waiting.
    self.postMessage(null)
  }
}
