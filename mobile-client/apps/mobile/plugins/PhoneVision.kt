package local.photofusion.mobile

import android.graphics.*
import org.json.JSONArray
import kotlin.math.*

internal fun normalized(values: FloatArray): FloatArray {
    val length = sqrt(values.fold(0f) { sum, v -> sum + v * v })
    require(length.isFinite() && length > 0f)
    for (i in values.indices) values[i] /= length
    return values
}

internal fun dot(a: FloatArray, b: FloatArray): Float {
    require(a.size == b.size)
    var sum = 0f
    for (i in a.indices) sum += a[i] * b[i]
    return sum
}

internal fun Bitmap.dHash(): Long {
    val small = Bitmap.createScaledBitmap(this, 9, 8, true)
    fun light(x: Int, y: Int): Int {
        val c = small.getPixel(x,y)
        return Color.red(c)*30 + Color.green(c)*59 + Color.blue(c)*11
    }
    var hash = 0L
    for (y in 0..7) for (x in 0..7)
        hash = (hash shl 1) or if (light(x,y) > light(x+1,y)) 1L else 0L
    if (small !== this) small.recycle()
    return hash
}

internal class PhoneVision(private val models: PhoneModels) {
    private val dictionary by lazy { JSONArray(models.json("chars.json")).also { require(it.length()==18385) } }
    private fun infer(name: String, source: Bitmap, w: Int, h: Int): Map<String, FloatArray> {
        val image = Bitmap.createScaledBitmap(source,w,h,true)
        val pixels = IntArray(w*h)
        image.getPixels(pixels,0,w,0,0,w,h)
        if (image !== source) image.recycle()
        val data = FloatArray(3*w*h)
        val bgr = name == "det" || name == "rec" || name == "yunet"
        val mean = when (name) {
            "det" -> floatArrayOf(.485f,.456f,.406f)
            "rec" -> floatArrayOf(.5f,.5f,.5f)
            else -> floatArrayOf(.48145466f,.4578275f,.40821073f)
        }
        val std = when (name) {
            "det" -> floatArrayOf(.229f,.224f,.225f)
            "rec" -> mean
            else -> floatArrayOf(.26862954f,.26130258f,.27577711f)
        }
        val raw = name == "yunet" || name == "sface"
        for (c in 0..2) {
            val shift = if (bgr) c*8 else (2-c)*8
            for (i in pixels.indices) {
                val byte = (pixels[i] ushr shift) and 255
                data[c*pixels.size+i] = if (raw) byte.toFloat() else (byte/255f - mean[c])/std[c]
            }
        }
        return models.run("$name.onnx",data,h,w)
    }

    fun vector(image: Bitmap, chinese: Boolean) =
        normalized(infer(if (chinese) "cn_vision" else "vision_model",image,224,224).values.first())

    fun ocr(image: Bitmap, active: () -> Boolean): String {
        val scale = min(1f,960f/max(image.width,image.height))
        fun dim(v: Int) = (v*scale/32).roundToInt().coerceIn(1,30)*32
        val w = dim(image.width)
        val h = dim(image.height)
        val scores = infer("det",image,w,h).values.first()
        require(scores.size == w*h)
        val stack = IntArray(scores.size)
        val hits = BooleanArray(scores.size) { scores[it] > .3f }
        val lines = mutableListOf<String>()
        for (i in hits.indices) {
            if (!hits[i]) continue
            if (!active() || lines.size >= 64) break
            var n = 1
            stack[0] = i
            hits[i] = false
            var count = 0
            var confidence = 0f
            val box = Rect(w,h,0,0)
            while (n>0) {
                val j = stack[--n]
                val x = j%w
                val y = j/w
                box.left = min(box.left,x)
                box.top = min(box.top,y)
                box.right = max(box.right,x+1)
                box.bottom = max(box.bottom,y+1)
                confidence += scores[j]
                count++
                for (b in max(0,y-1)..min(h-1,y+1)) for (a in max(0,x-1)..min(w-1,x+1)) {
                    val k = b*w+a
                    if (hits[k]) { hits[k] = false; stack[n++] = k }
                }
            }
            if (count < 15 || box.width()<4 || box.height()<3 || confidence/count < .5f) continue
            val pad = max(2,min(box.width(),box.height())*3/4)
            box.inset(-pad,-pad)
            box.intersect(0,0,w,h)
            val x = box.left*image.width/w
            val y = box.top*image.height/h
            val width = box.right*image.width/w-x
            val height = box.bottom*image.height/h-y
            if (width<=0 || height<=0) continue
            val crop = Bitmap.createBitmap(image,x,y,width,height)
            val output = infer("rec",crop,(width*48/height).coerceIn(32,640),48).values.first()
            if (crop !== image) crop.recycle()
            lines.add(decode(output))
        }
        return lines.joinToString("\n")
    }

    private fun decode(output: FloatArray): String {
        val size = dictionary.length()
        require(output.size%size==0)
        var prev = -1
        var score = 0f
        var n = 0
        val text = StringBuilder()
        for (start in output.indices step size) {
            var id = 0
            for (i in 1 until size) if (output[start+i] > output[start+id]) id = i
            if (id != 0 && id != prev) {
                score += output[start+id]
                n++
                text.append(dictionary.getString(id))
            }
            prev = id
        }
        return if (n>0 && score/n>=.55f) text.toString().trim() else ""
    }

    private data class Face(val rect: RectF, val points: FloatArray, val score: Float)
    fun faces(image: Bitmap): List<FloatArray> {
        val scale = 640f/max(image.width,image.height)
        val input = Bitmap.createBitmap(640,640,Bitmap.Config.ARGB_8888)
        val paint = Paint(Paint.FILTER_BITMAP_FLAG)
        Canvas(input).drawBitmap(image,null,RectF(0f,0f,image.width*scale,image.height*scale),paint)
        val out = infer("yunet",input,640,640)
        input.recycle()
        val candidates = mutableListOf<Face>()
        for (stride in listOf(8,16,32)) {
            val side = 640/stride
            val cls = out.getValue("cls_$stride")
            val obj = out.getValue("obj_$stride")
            val boxes = out.getValue("bbox_$stride")
            val points = out.getValue("kps_$stride")
            val unit = stride/scale
            for (i in 0 until side*side) {
                val score = sqrt(cls[i].coerceIn(0f,1f)*obj[i].coerceIn(0f,1f))
                if (!score.isFinite() || score<.8f) continue
                val col = i%side
                val row = i/side
                val x = (col+boxes[4*i])*unit
                val y = (row+boxes[4*i+1])*unit
                val rx = exp(boxes[4*i+2])*unit/2
                val ry = exp(boxes[4*i+3])*unit/2
                val rect = RectF(x-rx,y-ry,x+rx,y+ry)
                if (!rect.intersect(0f,0f,image.width.toFloat(),image.height.toFloat()) ||
                    min(rect.width(),rect.height()) < 16f) continue
                val pts = FloatArray(10) { (points[i*10+it]+if (it%2==0) col else row)*unit }
                candidates.add(Face(rect,pts,score))
            }
        }
        val keep = mutableListOf<RectF>()
        val embeddings = mutableListOf<FloatArray>()
        for ((rect, pts) in candidates.sortedByDescending { it.score }) {
            if (keep.size >= 20) break
            if (keep.any { other ->
                val r = RectF(other)
                if (!r.intersect(rect)) false else {
                    val area = r.width()*r.height()
                    area > .3f*(rect.width()*rect.height()+other.width()*other.height()-area)
                }
            }) continue
            val transform = align(pts) ?: continue
            keep.add(rect)
            val face = Bitmap.createBitmap(112,112,Bitmap.Config.ARGB_8888)
            Canvas(face).drawBitmap(image,transform,paint)
            embeddings.add(normalized(infer("sface",face,112,112).values.first()))
            face.recycle()
        }
        return embeddings
    }

    private fun align(src: FloatArray): Matrix? {
        val dst = floatArrayOf(38.2946f,51.6963f,73.5318f,51.5014f,56.0252f,71.7366f,41.5493f,92.3655f,70.7299f,92.2041f)
        fun center(p: FloatArray,c: Int) = (0..4).fold(0f) { s,i -> s + p[i*2+c] } / 5
        val x = center(src,0)
        val y = center(src,1)
        val u = center(dst,0)
        val v = center(dst,1)
        var a = 0f
        var b = 0f
        var d = 0f
        for (i in 0..8 step 2) {
            val dx = src[i]-x
            val dy = src[i+1]-y
            val du = dst[i]-u
            val dv = dst[i+1]-v
            a += dx*du + dy*dv
            b += dx*dv - dy*du
            d += dx*dx + dy*dy
        }
        if (!d.isFinite() || d<1f) return null
        a /= d
        b /= d
        return Matrix().apply {
            setValues(floatArrayOf(a,-b,u-a*x+b*y,b,a,v-b*x-a*y,0f,0f,1f))
        }
    }
}
