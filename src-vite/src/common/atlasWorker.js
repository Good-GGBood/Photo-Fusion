export const useBitmapRenderer=true

export function atlasWorker(){
  if(typeof OffscreenCanvas==='undefined'||!OffscreenCanvas.prototype.transferToImageBitmap)return null
  return new Worker(new URL('./osmPaint.worker.js',import.meta.url),{type:'module'})
}
