package local.photofusion.mobile

import android.app.Activity
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.database.sqlite.SQLiteDatabase
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.os.Build
import android.provider.MediaStore
import com.facebook.react.bridge.*
import org.json.*
import java.io.*
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.*
import kotlin.random.Random

internal fun photoUri(id: Long) = ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI,id)

private fun decode(context: Context, id: Long, limit: Int): Bitmap {
    val uri = photoUri(id)
    val resolver = context.contentResolver
    if (Build.VERSION.SDK_INT >= 28) {
        return ImageDecoder.decodeBitmap(ImageDecoder.createSource(resolver,uri)) { decoder, info, _ ->
            val ratio = max(info.size.width,info.size.height).toFloat()/limit
            if (ratio>1) decoder.setTargetSize(max(1,(info.size.width/ratio).roundToInt()),max(1,(info.size.height/ratio).roundToInt()))
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        }
    }
    val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it,null,opts) }
    opts.inJustDecodeBounds = false
    opts.inSampleSize = 1
    while (max(opts.outWidth,opts.outHeight)/opts.inSampleSize > limit) opts.inSampleSize *= 2
    return resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it,null,opts) } ?: throw IOException()
}

private fun features(values: FloatArray): ByteArray {
    val buffer = ByteBuffer.allocate(values.size*4)
    buffer.asFloatBuffer().put(values)
    return buffer.array()
}
private fun floats(data: ByteArray): FloatArray =
    FloatArray(data.size/4).also { ByteBuffer.wrap(data).asFloatBuffer().get(it) }

private data class Person(val id: Long, val vector: FloatArray)

// Chinese Whispers with a bounded neighbourhood. Never link faces from the same photo.
private fun groups(faces: List<Person>, active: () -> Boolean): List<List<Long>> {
    val edges = Array(faces.size) { mutableListOf<Pair<Int,Float>>() }
    for (i in faces.indices) {
        if (!active()) return emptyList()
        for (j in max(0,i-1024) until i) {
            if (faces[i].id == faces[j].id || edges[j].size >= 32) continue
            val similarity = dot(faces[i].vector,faces[j].vector)
            if (similarity >= .50f) {
                edges[i].add(j to similarity)
                edges[j].add(i to similarity)
                if (edges[i].size >= 32) break
            }
        }
    }
    val random = Random(17)
    val labels = IntArray(faces.size) { it }
    repeat(12) {
        for (i in faces.indices.shuffled(random)) {
            val votes = mutableMapOf<Int,Float>()
            for ((j,score) in edges[i]) votes[labels[j]] = (votes[labels[j]] ?: 0f)+score
            labels[i] = votes.maxByOrNull { it.value }?.key ?: labels[i]
        }
    }
    return faces.indices.groupBy { labels[it] }.values.map { set ->
        set.map { faces[it].id }.distinct()
    }.sortedByDescending { it.size }
}

private fun needed(mode: String) = when (mode) {
    "cn" -> listOf("cn_vision.onnx","cn_text.onnx","cn_tokenizer.json")
    "en" -> listOf("vision_model.onnx","text_model.onnx","tokenizer.json")
    "similar" -> listOf("vision_model.onnx")
    "ocr" -> listOf("det.onnx","rec.onnx","chars.json")
    "faces" -> listOf("yunet.onnx","sface.onnx")
    "duplicates" -> emptyList()
    else -> throw IllegalArgumentException()
}

class PhotoFusionAi(private val app: ReactApplicationContext) : ReactContextBaseJavaModule(app) {
    override fun getName() = "PhotoFusionAi"
    private val worker = Executors.newSingleThreadExecutor()
    private val ticket = AtomicLong()
    @Volatile private var progress = 0
    @Volatile private var preview: String? = null
    private var importing: Promise? = null
    private val listener = object : BaseActivityEventListener() {
        override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
            if (requestCode != 27463) return
            val promise = importing ?: return
            importing = null
            val uri = data?.data
            if (resultCode != Activity.RESULT_OK || uri == null) { promise.resolve(false); return }
            worker.execute {
                try {
                    PhoneModels(app).use { it.importPack(uri) }
                    promise.resolve(true)
                } catch (_: Exception) { promise.reject("pack","Invalid model pack") }
            }
        }
    }
    init { app.addActivityEventListener(listener) }

    @ReactMethod fun importPack(promise: Promise) {
        val activity = app.currentActivity
        if (activity == null || importing != null) { promise.resolve(false); return }
        importing = promise
        try {
            activity.startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
            },27463)
        } catch (_: Exception) { importing = null; promise.reject("picker","Picker unavailable") }
    }

    @ReactMethod fun download(mode: String, mirror: String, promise: Promise) {
        worker.execute {
            try {
                PhoneModels(app).use { it.download(needed(mode),mirror) }
                promise.resolve(true)
            } catch (_: Exception) { promise.reject("download","Unable to download verified models") }
        }
    }

    @ReactMethod fun vault(id: String, promise: Promise) {
        try {
            val activity = requireNotNull(app.currentActivity)
            activity.startActivity(Intent(activity,PrivatePhotos::class.java).apply {
                if (id.isNotEmpty()) putExtra("add",id.toLong())
            })
            promise.resolve(true)
        } catch (_: Exception) { promise.reject("vault","Cannot open private photos") }
    }

    @ReactMethod fun cancel(id: Double) {
        if (ticket.compareAndSet(id.toLong(),-1)) preview = null
    }
    @ReactMethod fun count(id: Double, promise: Promise) {
        val data = Arguments.createMap()
        if (id.toLong()==ticket.get()) {
            data.putInt("done", progress)
            data.putString("preview", preview)
        }
        promise.resolve(data)
    }

    @ReactMethod fun search(id: Double, mode: String, query: String, json: String, promise: Promise) {
        val number = id.toLong()
        ticket.set(number)
        progress = 0
        preview = null
        val active = { ticket.get() == number }
        worker.execute {
            try {
                if (!active()) { promise.resolve(null); return@execute }
                PhoneModels(app).use { models ->
                    models.requireAll(needed(mode))
                    val database = File(app.noBackupFilesDir,"phone-index-v1.db")
                    SQLiteDatabase.openOrCreateDatabase(database,null).use { db ->
                        db.execSQL("CREATE TABLE IF NOT EXISTS features(id INTEGER,kind TEXT,version TEXT,data BLOB,PRIMARY KEY(id,kind))")
                        val result = find(models,db,mode,query.take(160),JSONArray(json),active)
                        promise.resolve(if (active()) result.toString() else null)
                    }
                }
            } catch (_: MissingModels) { promise.reject("models","Install local models") }
              catch (_: OutOfMemoryError) { promise.reject("memory","Not enough memory") }
              catch (_: Exception) { promise.reject("search","Device search unavailable") }
              catch (_: LinkageError) { promise.reject("runtime","Runtime unavailable") }
        }
    }

    private fun find(models: PhoneModels, db: SQLiteDatabase, mode: String, query: String, items: JSONArray,
                     active: () -> Boolean): JSONObject {
        val engine = PhoneVision(models)
        val rows = linkedMapOf<Long,String>()
        for (i in 0 until items.length()) {
            val pair = items.getJSONArray(i)
            rows[pair.getString(0).toLong()] = pair.getString(1)+":"+models.revision
        }
        fun cached(id: Long, kind: String, produce: () -> ByteArray): ByteArray {
            val version = rows.getValue(id)
            db.rawQuery("SELECT data FROM features WHERE id=? AND kind=? AND version=?",
                arrayOf(id.toString(),kind,version)).use { if (it.moveToFirst()) return it.getBlob(0) }
            val data = produce()
            if (active()) db.execSQL("INSERT OR REPLACE INTO features VALUES(?,?,?,?)",arrayOf(id,kind,version,data))
            return data
        }
        fun visual(id: Long, kind: String, produce: (Bitmap) -> ByteArray): ByteArray = cached(id,kind) {
            val image = decode(app,id,if (kind=="ocr" || kind=="faces") 1280 else 512)
            try { produce(image) } finally { image.recycle() }
        }
        fun vector(id: Long) = floats(visual(id,if (mode=="cn") "cn" else "en") {
            features(engine.vector(it,mode=="cn"))
        })
        fun hash(id: Long) = ByteBuffer.wrap(visual(id,"dh") {
            ByteBuffer.allocate(8).putLong(it.dHash()).array()
        }).long
        val anchor = if (mode=="similar") query.toLong().also { require(rows.containsKey(it)) } else null
        val target = when (mode) {
            "similar" -> vector(requireNotNull(anchor))
            "cn","en" -> models.text(query,mode=="cn")
            else -> null
        }
        val fingerprint = anchor?.let { hash(it) }
        val found = mutableListOf<Pair<Long,Float>>()
        val same = linkedMapOf<String,MutableList<Long>>()
        val people = mutableListOf<Person>()
        fun ranked(limit: Int = Int.MAX_VALUE): List<String> {
            val best = found.maxOfOrNull { it.second } ?: 0f
            val cutoff = when (mode) {
                "cn" -> max(.38f,best-.035f)
                "en" -> max(.23f,best-.035f)
                "similar" -> max(.55f,best-.22f)
                else -> 0f
            }
            return found.asSequence().filter { it.second>=cutoff }.sortedByDescending { it.second }
                .take(limit).map { it.first.toString() }.toList()
        }
        var lastUpdate = 0L
        var skipped = 0
        for (id in rows.keys) {
            if (!active()) return JSONObject()
            try {
                when (mode) {
                    "duplicates" -> {
                        val digest = cached(id,"sha256") {
                            val sha = MessageDigest.getInstance("SHA-256")
                            requireNotNull(app.contentResolver.openInputStream(photoUri(id))).use { stream ->
                                val buffer = ByteArray(65536)
                                while (active()) {
                                    val n = stream.read(buffer)
                                    if (n<0) break
                                    sha.update(buffer,0,n)
                                }
                            }
                            sha.digest()
                        }
                        same.getOrPut(hex(digest)) { mutableListOf() }.add(id)
                    }
                    "faces" -> {
                        val data = floats(visual(id,mode) { bitmap ->
                            val embeddings = engine.faces(bitmap)
                            features(FloatArray(embeddings.size*128) { embeddings[it/128][it%128] })
                        })
                        for (offset in data.indices step 128)
                            people.add(Person(id,data.copyOfRange(offset,offset+128)))
                    }
                    "ocr" -> {
                        val text = String(visual(id,mode) { engine.ocr(it,active).toByteArray() },Charsets.UTF_8)
                        if (text.contains(query,true)) found.add(id to 1f)
                    }
                    else -> {
                        if (id!=anchor) {
                            val score = dot(vector(id),requireNotNull(target))
                            val rank = if (fingerprint == null) score
                                else .8f*score+.2f*(1-java.lang.Long.bitCount(hash(id) xor fingerprint)/64f)
                            found.add(id to rank)
                        }
                    }
                }
            } catch (_: IOException) { skipped++ }
              catch (_: SecurityException) { skipped++ }
              catch (_: IllegalArgumentException) { skipped++ }
            if (active()) {
                progress++
                val now = android.os.SystemClock.elapsedRealtime()
                if (found.isNotEmpty() && now-lastUpdate >= 900) {
                    preview = JSONArray(ranked(60)).toString()
                    lastUpdate = now
                }
            }
        }
        val clusters = when (mode) {
            "duplicates" -> same.values.filter { it.size>1 }
            "faces" -> groups(people,active)
            else -> emptyList()
        }
        val ordered = ranked()
        return JSONObject().put("ids",JSONArray(ordered)).put("skipped",skipped)
            .put("groups",JSONArray(clusters.map { group -> group.map { it.toString() } }))
    }

    override fun invalidate() {
        ticket.set(-1)
        app.removeActivityEventListener(listener)
        importing = null
        worker.shutdownNow()
        super.invalidate()
    }
}
