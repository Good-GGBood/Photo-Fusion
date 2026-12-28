package local.photofusion.mobile

import android.app.Activity
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.PointF
import android.view.MotionEvent
import android.view.View
import org.maplibre.geojson.Point
import org.maplibre.geojson.LineString
import org.maplibre.geojson.MultiLineString
import org.maplibre.android.style.expressions.Expression
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.view.Gravity
import android.widget.*
import com.facebook.react.bridge.*
import java.io.File
import android.database.sqlite.SQLiteDatabase
import android.system.Os
import java.io.DataInputStream
import java.security.MessageDigest
import java.util.zip.CRC32
import org.json.JSONObject
import org.json.JSONArray
import org.maplibre.android.style.layers.PropertyFactory
import kotlin.math.*
import java.util.concurrent.Executors
import org.maplibre.android.MapLibre
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.maps.*

private data class Pin(val coords: LatLng, val count: Int)
private data class Session(val archive: File, val pins: List<Pin>, val zh: Boolean, val center: LatLng, val zoom: Double,
                           val fallback: File?, val coverage: Set<String>) {
    var target = center
    var level = zoom
    fun covered(): Boolean {
        if (coverage.isEmpty()) return true
        val z = (level - 1).toInt().coerceIn(0,14)
        val n = 1 shl z
        val x = Math.floorMod(floor((target.longitude + 180) / 360 * n).toInt(), n)
        val y = floor((1 - asinh(tan(Math.toRadians(target.latitude.coerceIn(-85.051128,85.051128)))) / PI) * n / 2).toInt()
        return "$z/$x/$y" in coverage
    }
}
@Volatile private var session: Session? = null
private const val REQUEST = 29641
private const val EXPORT = 29642
private const val INSTALL = 29643
private const val LIMIT = 96 * 1024 * 1024

class PhotoFusionMap(private val app: ReactApplicationContext) : ReactContextBaseJavaModule(app) {
    override fun getName() = "PhotoFusionMap"
    private val writer = Executors.newSingleThreadExecutor()
    private val scratch = File(app.cacheDir, "atlas-transfer.pfosm")
    private var transfer = ""
    private var pending: Promise? = null
    @Volatile private var busy = false
    private val listener = object : BaseActivityEventListener() {
        override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
            if (requestCode != REQUEST && requestCode != EXPORT && requestCode != INSTALL) return
            val promise = pending ?: return
            pending = null
            val last = session
            session = null
            val uri = data?.data
            if (requestCode == INSTALL) {
                if (resultCode == Activity.RESULT_OK && uri?.scheme == "content") {
                    writer.execute {
                        try {
                            installChina(uri)
                            promise.resolve(1)
                        } catch (_: Exception) { promise.reject("map", "Invalid China map or insufficient storage") }
                        finally { busy = false }
                    }
                } else {
                    busy = false
                    promise.resolve(0)
                }
            } else if (requestCode == EXPORT && resultCode == Activity.RESULT_OK && uri?.scheme == "content") {
                writer.execute {
                    try {
                        app.contentResolver.openOutputStream(uri, "wt")!!.use { out ->
                            scratch.inputStream().use { it.copyTo(out) }
                        }
                        promise.resolve(0)
                    } catch (_: Exception) { promise.reject("export", "Could not save offline map") }
                    finally { scratch.delete(); busy = false }
                }
            } else {
                scratch.delete()
                region.delete()
                busy = false
                if (resultCode == Activity.RESULT_FIRST_USER) promise.reject("map", "Map unavailable")
                else if (last == null) promise.resolve(-1)
                else promise.resolve(Arguments.createMap().apply {
                    putInt("index", data?.getIntExtra("pin", -1) ?: -1)
                    putDouble("lat",last.target.latitude)
                    putDouble("lon",last.target.longitude)
                    putDouble("zoom",last.level)
                })
            }
        }
    }
    init { app.addActivityEventListener(listener) }

    // A single bounded temporary file. Neither a URL nor a local path crosses this bridge.
    @ReactMethod fun block(id: String, offset: Int, encoded: String, promise: Promise) {
        writer.execute {
            try {
                require(!busy && id.matches(Regex("[0-9]{1,20}")) && encoded.length in 1..262144)
                val bytes = Base64.decode(encoded, Base64.NO_WRAP)
                if (offset == 0) {
                    require(bytes.size >= 127 && bytes.copyOfRange(0,8).contentEquals("PFOSM1\r\n".toByteArray()))
                    transfer = id
                    scratch.writeBytes(bytes)
                } else {
                    require(transfer == id && scratch.length() == offset.toLong() && offset <= LIMIT - bytes.size)
                    scratch.appendBytes(bytes)
                }
                promise.resolve(offset + bytes.size)
            } catch (_: Exception) { promise.reject("map", "Invalid map block") }
        }
    }

    @ReactMethod fun open(id: String, size: Int, export: Boolean, rows: ReadableArray,
                          zh: Boolean, lat: Double, lon: Double, zoom: Double, promise: Promise) {
        val pins = try {
            require(lat in -90.0..90.0 && lon in -180.0..180.0 && zoom in 0.0..20.0)
            List(rows.size()) { i ->
                val row = rows.getArray(i)!!
                val x = row.getDouble(0)
                val y = row.getDouble(1)
                require(x in -90.0..90.0 && y in -180.0..180.0 && row.getInt(2) > 0)
                Pin(LatLng(x,y),row.getInt(2))
            }
        } catch (_: Exception) { promise.reject("invalid", "Invalid coordinates"); return }
        writer.execute {
            if (busy || (size == 0 && export) || (size != 0 &&
                (id != transfer || size !in 127..LIMIT || scratch.length() != size.toLong()))) {
                promise.reject("map", "Map unavailable")
                return@execute
            }
            busy = true
            transfer = ""
            try {
                val file = when {
                    export -> scratch
                    size > 0 -> regionDatabase()
                    else -> archive()
                }
                // Only small, sparse archives need a second source. Do not
                // enumerate the national database or use the UI thread for I/O.
                val sparse = !export && file != national
                val coverage = mutableSetOf<String>()
                if (sparse) SQLiteDatabase.openDatabase(file.path, null, SQLiteDatabase.OPEN_READONLY).use { db ->
                    db.rawQuery("SELECT zoom_level,tile_column,tile_row FROM tiles LIMIT 4096",null).use { rows ->
                        while (rows.moveToNext()) {
                            val z = rows.getInt(0)
                            val x = rows.getInt(1)
                            val y = (1 shl z)-1-rows.getInt(2)
                            coverage.add("$z/$x/$y")
                        }
                    }
                }
                val underlay = if (!sparse) null else if (archive() == national) national
                    else runCatching { overview() }.getOrNull()
                app.runOnUiQueueThread {
                    try {
                        val activity = requireNotNull(app.currentActivity)
                        require(!activity.isFinishing)
                        pending = promise
                        if (export) {
                            val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                                addCategory(Intent.CATEGORY_OPENABLE)
                                type = "application/octet-stream"
                                putExtra(Intent.EXTRA_TITLE, "Photo-Fusion.pfosm")
                            }
                            activity.startActivityForResult(intent, EXPORT)
                        } else {
                            session = Session(file, pins, zh, LatLng(lat,lon), zoom, underlay, coverage)
                            activity.startActivityForResult(Intent(activity, PhotoFusionMapActivity::class.java), REQUEST)
                        }
                    } catch (_: Exception) {
                        session = null
                        pending = null
                        busy = false
                        promise.reject("activity", "Could not open map")
                    }
                }
            } catch (_: Exception) { busy = false; promise.reject("file", "Could not prepare map") }
        }
    }
    private val io = Executors.newSingleThreadExecutor()
    private val national = File(app.filesDir, "Photo-Fusion-China-20261227.mbtiles")
    private val region = File(app.cacheDir, "osm-area.mbtiles")
    private val manifest by lazy {
        app.assets.open("china.json").bufferedReader().use { JSONObject(it.readText()) }
    }
    private val base by lazy {
        val file = File(app.filesDir, "base-osm-20261227.mbtiles")
        if (!file.isFile || file.length() == 0L) {
            val tmp = File(app.filesDir, "base-osm.tmp")
            app.assets.open("base.mbtiles").use { input -> tmp.outputStream().use { input.copyTo(it) } }
            Os.rename(tmp.path, file.path)
        }
        file
    }
    private fun archive() = if (national.isFile && national.length() == manifest.getLong("bytes")) national else base

    // MapLibre overzooms at the archive's advertised maximum, not when an
    // individual tile is absent. Build a bounded z0–7 source from our own asset.
    private fun overview(): File {
        val file = File(app.cacheDir,"osm-overview-20261227.mbtiles")
        if (file.length() > 0) return file
        val tmp = File(app.cacheDir,"osm-overview.tmp")
        SQLiteDatabase.deleteDatabase(tmp)
        SQLiteDatabase.openOrCreateDatabase(tmp,null).use { db ->
            db.execSQL("ATTACH DATABASE ? AS bundle",arrayOf(base.path))
            db.execSQL("CREATE TABLE metadata AS SELECT name,value FROM bundle.metadata")
            db.execSQL("UPDATE metadata SET value='7' WHERE name='maxzoom'")
            db.execSQL("CREATE TABLE tiles AS SELECT zoom_level,tile_column,tile_row,tile_data FROM bundle.tiles WHERE zoom_level<=7")
            db.execSQL("CREATE UNIQUE INDEX tile_index ON tiles(zoom_level,tile_column,tile_row)")
        }
        Os.rename(tmp.path,file.path)
        return file
    }

    @ReactMethod fun install(promise: Promise) {
        writer.execute {
            if (busy) { promise.reject("busy", "Map in use"); return@execute }
            busy = true
            app.runOnUiQueueThread {
                try {
                    val activity = requireNotNull(app.currentActivity)
                    require(!activity.isFinishing)
                    pending = promise
                    activity.startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        putExtra(Intent.EXTRA_LOCAL_ONLY, true)
                    }, INSTALL)
                } catch (_: Exception) {
                    pending = null
                    busy = false
                    promise.reject("map", "Could not open file picker")
                }
            }
        }
    }

    // Only the matching local build may become a national SQLite database.
    private fun installChina(uri: Uri) {
        val tmp = File(app.filesDir, "china-osm.tmp")
        val length = manifest.getLong("bytes")
        val digest = MessageDigest.getInstance("SHA-256")
        try {
            tmp.delete()
            require(app.filesDir.usableSpace > length + 128L * 1048576)
            var total = 0L
            requireNotNull(app.contentResolver.openInputStream(uri)).use { input ->
                tmp.outputStream().use { out ->
                    val block = ByteArray(262144)
                    while (true) {
                        val n = input.read(block)
                        if (n < 0) break
                        total += n
                        require(total <= length && !Thread.currentThread().isInterrupted)
                        digest.update(block, 0, n)
                        out.write(block, 0, n)
                    }
                    out.fd.sync()
                }
            }
            require(total == length && digest.digest().joinToString("") { "%02x".format(it) } == manifest.getString("sha256"))
            Os.rename(tmp.path, national.path)
        } finally { tmp.delete() }
    }

    // Rebuild a small temporary MBTiles from the checked transfer. Never execute imported SQL.
    private fun regionDatabase(): File {
        region.delete()
        DataInputStream(scratch.inputStream().buffered()).use { input ->
            val header = ByteArray(8)
            input.readFully(header)
            require(header.contentEquals("PFOSM1\r\n".toByteArray()))
            val length = Integer.reverseBytes(input.readInt())
            require(length in 1..16368)
            val expected = Integer.reverseBytes(input.readInt())
            val crc = CRC32()
            val bytes = ByteArray(length)
            input.readFully(bytes)
            crc.update(bytes)
            val meta = JSONObject(String(bytes, Charsets.UTF_8))
            val coords = meta.getJSONArray("coords")
            val lengths = meta.getJSONArray("lengths")
            require(coords.length() in 1..480 && coords.length() == lengths.length())
            SQLiteDatabase.openOrCreateDatabase(region, null).use { db ->
                db.beginTransaction()
                try {
                    db.execSQL("CREATE TABLE metadata(name TEXT PRIMARY KEY,value TEXT)")
                    db.execSQL("CREATE TABLE tiles(zoom_level INTEGER,tile_column INTEGER,tile_row INTEGER,tile_data BLOB, PRIMARY KEY(zoom_level,tile_column,tile_row))")
                    var max = -1
                    for (i in 0 until coords.length()) {
                        val n = lengths.getInt(i)
                        if (n == 0) continue
                        require(n in 1..2097152)
                        val tile = coords.getJSONArray(i)
                        val z = tile.getInt(0)
                        val x = tile.getInt(1)
                        val y = tile.getInt(2)
                        require(z in 0..14 && x in 0 until (1 shl z) && y in 0 until (1 shl z))
                        val data = ByteArray(n)
                        input.readFully(data)
                        crc.update(data)
                        require(n >= 18 && data[0].toInt() == 31 && data[1].toInt() == -117)
                        db.execSQL("INSERT INTO tiles VALUES(?,?,?,?)", arrayOf<Any>(z,x,(1 shl z)-1-y,data))
                        max = maxOf(max,z)
                    }
                    require(max >= 0 && input.read() == -1 && crc.value.toInt() == expected)
                    for ((k,v) in mapOf("name" to "Photo Fusion OSM","format" to "pbf","minzoom" to "0","maxzoom" to max.toString())) {
                        db.execSQL("INSERT INTO metadata VALUES(?,?)", arrayOf(k,v))
                    }
                    db.setTransactionSuccessful()
                } finally { db.endTransaction() }
            }
        }
        return region
    }

    private var database: SQLiteDatabase? = null
    @ReactMethod fun read(z: Int, x: Int, y: Int, promise: Promise) {
        io.execute {
            try {
                require(z in 0..14 && x in 0 until (1 shl z) && y in 0 until (1 shl z))
                val file = archive()
                val db = database?.takeIf { it.path == file.path } ?: run {
                    database?.close()
                    SQLiteDatabase.openDatabase(file.path, null, SQLiteDatabase.OPEN_READONLY or
                        SQLiteDatabase.NO_LOCALIZED_COLLATORS).also { database = it }
                }
                val args = arrayOf(z.toString(), x.toString(), ((1 shl z)-1-y).toString())
                db.rawQuery("SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=? AND length(tile_data) BETWEEN 1 AND 2097152 LIMIT 1", args).use {
                    promise.resolve(if (it.moveToFirst()) Base64.encodeToString(it.getBlob(0), Base64.NO_WRAP) else "")
                }
            } catch (_: Exception) { promise.reject("tile", "Map data unavailable") }
        }
    }
    override fun invalidate() {
        app.removeActivityEventListener(listener)
        if (pending != null) session = null
        pending = null
        io.execute { database?.close(); database = null }
        io.shutdown()
        writer.shutdownNow()
        super.invalidate()
    }
}


// Native renderer reads a local MBTiles archive only. No remote style, API key or geocoder.
@Suppress("DEPRECATION")
// A marker or a zoom button may receive the second pointer. Take ownership
// of the *whole* gesture, cancel that tap, and keep the first midpoint's
// geographic position under both fingers. Map rotation and tilt are disabled.
private class PhotoViewport(activity: Activity) : FrameLayout(activity) {
    var map: MapLibreMap? = null
    var onSettled: (() -> Unit)? = null
    var pinching = false
        private set
    private var tracking = false
    private var initialSpan = 0.0
    private var initialZoom = 0.0
    private var anchor = LatLng()
    private var span = 0.0
    private val focus = PointF()
    // A slow renderer may still be drawing the last zoom when the next
    // vsync arrives. Keep just the latest fingers, never a queue of cameras.
    private var pending = false
    private var queued = false
    private var awaitingFrame = false
    private val applyCamera = object : Runnable {
        override fun run() {
            if (pending && pinching && awaitingFrame) {
                // Skip at most one display tick. A slow first tile or a no-op
                // at the zoom limit might not produce a render callback.
                awaitingFrame = false
                postOnAnimation(this)
                return
            }
            queued = false
            if (pending && pinching) {
                awaitingFrame = true
                commitCamera()
            }
        }
    }
    fun frameDrawn() {
        awaitingFrame = false
    }
    private fun scheduleCamera() {
        if (pending && !queued && pinching) {
            queued = true
            postOnAnimation(applyCamera)
        }
    }
    private fun commitCamera() {
        pending = false
        val camera = map ?: return
        val zoom = (initialZoom + log2(span / initialSpan)).coerceIn(0.0,18.0)
        val multiplier = 2.0.pow(camera.cameraPosition.zoom - zoom)
        val projection = camera.projection
        val center = projection.toScreenLocation(anchor)
        center.offset(((width/2f - focus.x)*multiplier).toFloat(),
            ((height/2f - focus.y)*multiplier).toFloat())
        camera.moveCamera(CameraUpdateFactory.newLatLngZoom(projection.fromScreenLocation(center), zoom))
    }
    private fun measurePointers(e: MotionEvent) {
        val x = (e.getX(0)+e.getX(1))/2f
        val y = (e.getY(0)+e.getY(1))/2f
        val distance = hypot((e.getX(1)-e.getX(0)).toDouble(), (e.getY(1)-e.getY(0)).toDouble()).coerceAtLeast(1.0)
        if (x != focus.x || y != focus.y || span != distance) {
            focus.set(x, y)
            span = distance
            pending = true
        }
    }
    private fun finishPinch() {
        if (!pinching) return
        cancelFrame()
        // Commit even if the renderer is still busy. The next gesture and
        // the album must both see the position where the fingers stopped.
        if (pending) commitCamera()
        pinching = false
        onSettled?.invoke()
    }
    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        val camera = map ?: return super.dispatchTouchEvent(event)
        val action = event.actionMasked
        if (action == MotionEvent.ACTION_DOWN) {
            finishPinch()
            tracking = false
        }
        if (action == MotionEvent.ACTION_POINTER_DOWN && event.pointerCount == 2) {
            if (!tracking) {
                val cancel = MotionEvent.obtain(event)
                cancel.action = MotionEvent.ACTION_CANCEL
                try { super.dispatchTouchEvent(cancel) } finally { cancel.recycle() }
            }
            tracking = true
            pinching = true
            camera.cancelTransitions()
            measurePointers(event)
            pending = false
            initialSpan = span
            initialZoom = camera.cameraPosition.zoom
            anchor = camera.projection.fromScreenLocation(focus)
            return true
        }
        if (!tracking) return super.dispatchTouchEvent(event)
        when (action) {
            MotionEvent.ACTION_MOVE -> if (pinching && event.pointerCount == 2) {
                measurePointers(event)
                scheduleCamera()
            }
            MotionEvent.ACTION_POINTER_UP -> {
                if (pinching && event.pointerCount == 2) measurePointers(event)
                finishPinch()
            }
            MotionEvent.ACTION_POINTER_DOWN -> finishPinch()
            MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_UP -> {
                finishPinch()
                tracking = false
            }
        }
        return true
    }
    private fun cancelFrame() {
        removeCallbacks(applyCamera)
        queued = false
        awaitingFrame = false
    }
    override fun onDetachedFromWindow() {
        cancelFrame()
        pending = false
        pinching = false
        tracking = false
        super.onDetachedFromWindow()
    }
}

class PhotoFusionMapActivity : Activity() {
    private var view: MapView? = null
    private fun dp(n: Int) = (n * resources.displayMetrics.density).toInt()
    private fun fail() { setResult(RESULT_FIRST_USER); finish() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val data = session ?: return finish()
        fun tr(cn: String, en: String) = if (data.zh) cn else en
        try {
            MapLibre.getInstance(this)
            val layout = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setBackgroundColor(Color.WHITE)
                setOnApplyWindowInsetsListener { v, insets ->
                    v.setPadding(0, insets.systemWindowInsetTop, 0, insets.systemWindowInsetBottom)
                    insets
                }
            }
            setContentView(layout)
            val bar = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
            layout.addView(bar)
            fun button(title: String, action: () -> Unit) = Button(this, null, android.R.attr.borderlessButtonStyle).apply {
                text = title
                setTextColor(Color.rgb(15,92,79))
                isAllCaps = false
                setOnClickListener { action() }
            }
            bar.addView(button(tr("‹ 返回", "‹ Back")) { finish() })
            val status = TextView(this).apply {
                gravity = Gravity.CENTER
                text = tr("正在绘制…", "Drawing…")
                setTextColor(Color.DKGRAY)
            }
            bar.addView(status, LinearLayout.LayoutParams(0,-2,1f))
            val surface = MapView(this, MapLibreMapOptions.createFromAttributes(this)
                .compassEnabled(false).rotateGesturesEnabled(false).tiltGesturesEnabled(false)
                .logoEnabled(false).attributionEnabled(false).textureMode(true)
                .localIdeographFontFamilyEnabled(false))
            view = surface
            val frame = PhotoViewport(this)
            val overlay = FrameLayout(this)
            frame.addView(surface, FrameLayout.LayoutParams(-1,-1))
            val labels = MapLabels(this)
            frame.addView(labels, FrameLayout.LayoutParams(-1,-1))
            frame.addView(overlay, FrameLayout.LayoutParams(-1,-1))
            layout.addView(frame,LinearLayout.LayoutParams(-1,0,1f))
            layout.addView(TextView(this).apply {
                text = "© OpenStreetMap contributors · ODbL · MapLibre"
                textSize = 11f
                gravity = Gravity.CENTER
                setTextColor(Color.DKGRAY)
                setPadding(0,dp(6),0,dp(6))
            })
            surface.onCreate(savedInstanceState)
            surface.addOnDidFailLoadingMapListener { status.text = tr("地图加载失败", "Map unavailable") }
            surface.getMapAsync { map ->
                if (isFinishing || view == null) return@getMapAsync
                map.setMinZoomPreference(0.0)
                map.setMaxZoomPreference(18.0)
                val style = JSONObject(assets.open("atlas-style.json").bufferedReader().use { it.readText() }
                    .replace("LOCAL_ARCHIVE", data.archive.absolutePath))
                val fallbackIds = mutableListOf<String>()
                data.fallback?.let { file ->
                    style.getJSONObject("sources").put("overview",JSONObject()
                        .put("type","vector").put("url","mbtiles://" + file.absolutePath))
                    val original = style.getJSONArray("layers")
                    val layers = JSONArray().put(original.getJSONObject(0))
                    for (i in 1 until original.length()) {
                        val layer = JSONObject(original.getJSONObject(i).toString())
                        val id = "overview-" + layer.getString("id")
                        fallbackIds.add(id)
                        layers.put(layer.put("id",id).put("source","overview"))
                    }
                    for (i in 1 until original.length()) layers.put(original.getJSONObject(i))
                    style.put("layers", layers)
                }
                val home = CameraUpdateFactory.newLatLngZoom(data.center, (data.zoom - 1).coerceIn(0.0,18.0))
                map.moveCamera(home)
                bar.addView(button(tr("回到初始", "Reset")) { map.animateCamera(home) })
                map.setStyle(Style.Builder().fromJson(style.toString())) { currentStyle ->
                    if (isFinishing || view == null) return@setStyle
                    val controls = LinearLayout(this).apply {
                        orientation = LinearLayout.VERTICAL
                        setBackgroundColor(Color.argb(241,255,255,255))
                        elevation = dp(3).toFloat()
                    }
                    fun step(title: String, description: String, change: Double) = button(title) {
                        val camera = map.cameraPosition
                        val target = camera.target ?: return@button
                        map.moveCamera(CameraUpdateFactory.newLatLngZoom(target,(camera.zoom+change).coerceIn(0.0,18.0)))
                    }.apply {
                        textSize = 24f
                        contentDescription = description
                        setPadding(0,0,0,0)
                        controls.addView(this, LinearLayout.LayoutParams(dp(48),dp(48)))
                    }
                    val plus = step("+",tr("放大","Zoom in"),1.0)
                    val minus = step("−",tr("缩小","Zoom out"),-1.0)
                    frame.addView(controls,FrameLayout.LayoutParams(-2,-2,Gravity.END or Gravity.BOTTOM).apply {
                        setMargins(dp(12),dp(12),dp(12),dp(16))
                    })
                    var overviewVisible: Boolean? = null
                    fun rememberCamera() {
                        val camera = map.cameraPosition
                        data.target = camera.target ?: return
                        data.level = (camera.zoom + 1).coerceIn(1.0,19.0)
                        plus.isEnabled = data.level < 18.999
                        minus.isEnabled = data.level > 1.001
                        plus.alpha = if (plus.isEnabled) 1f else .35f
                        minus.alpha = if (minus.isEnabled) 1f else .35f
                        val missing = !data.covered()
                        if (missing != overviewVisible) {
                            overviewVisible = missing
                            fallbackIds.forEach { id -> currentStyle.getLayer(id)?.setProperties(
                                PropertyFactory.visibility(if (missing) "visible" else "none")) }
                            status.text = when {
                                missing && data.fallback == null -> tr("暂无覆盖","No coverage")
                                missing && data.fallback?.name?.startsWith("osm-overview") == true -> tr("仅概览","Overview only")
                                else -> tr("离线照片地图", "Offline map")
                            }
                        }
                    }
                    rememberCamera()
                    // Keep photo counts tappable independently of glyph loading and label collisions.
                    val markers = mutableListOf<Pair<TextView, LatLng>>()
                    // MapLibre expects latitude/longitude pairs and returns screen pixels.
                    // Project the whole library only at rest. During movement reuse the
                    // visible markers' buffers, with one JNI call per camera update.
                    val coordinates = DoubleArray(2 * data.pins.size)
                    data.pins.forEachIndexed { i, pin ->
                        coordinates[2*i] = pin.coords.latitude
                        coordinates[2*i+1] = pin.coords.longitude
                    }
                    val pixels = DoubleArray(coordinates.size)
                    val radius = dp(21)
                    var visibleCoords = DoubleArray(0)
                    var visiblePixels = DoubleArray(0)
                    fun positionMarkers() {
                        if (view == null || markers.isEmpty()) return
                        map.projection.toScreenLocations(visibleCoords, visiblePixels)
                        markers.forEachIndexed { i, (marker, _) ->
                            marker.translationX = visiblePixels[2*i].toFloat() - radius
                            marker.translationY = visiblePixels[2*i+1].toFloat() - radius
                        }
                    }
                    var visibleGroups: List<List<Int>> = emptyList()
                    val margin = dp(20)
                    val spacing = dp(46)
                    fun draw() {
                        if (isFinishing || view == null) return
                        val cells = mutableMapOf<Pair<Int,Int>, MutableList<Int>>()
                        if (coordinates.isEmpty()) return
                        map.projection.toScreenLocations(coordinates, pixels)
                        val right = surface.width + margin
                        val bottom = surface.height + margin
                        for (i in data.pins.indices) {
                            val x = pixels[2*i]
                            val y = pixels[2*i+1]
                            if (x >= -margin && x <= right && y >= -margin && y <= bottom) {
                                val cell = x.toInt()/spacing to y.toInt()/spacing
                                cells.getOrPut(cell) { mutableListOf() }.add(i)
                            }
                        }
                        val groups = cells.values.toList()
                        // A camera change need not recreate every Android view.
                        // The immutable pin list fixes each group's title and click target.
                        if (visibleGroups == groups) {
                            positionMarkers()
                            return
                        }
                        visibleGroups = groups
                        overlay.removeAllViews()
                        markers.clear()
                        visibleCoords = DoubleArray(2 * groups.size)
                        visiblePixels = DoubleArray(visibleCoords.size)
                        for ((i, ids) in groups.withIndex()) {
                            val total = ids.sumOf { data.pins[it].count }
                            val point = data.pins[ids.first()].coords
                            visibleCoords[2*i] = point.latitude
                            visibleCoords[2*i+1] = point.longitude
                            val marker = TextView(this@PhotoFusionMapActivity).apply {
                                text = if (total > 999) "999+" else total.toString()
                                gravity = Gravity.CENTER
                                setTextColor(Color.WHITE)
                                setTypeface(typeface, android.graphics.Typeface.BOLD)
                                textSize = if (total > 99) 12f else 15f
                                contentDescription = tr("${total} 张照片", "${total} photos")
                                background = GradientDrawable().apply {
                                    shape = GradientDrawable.OVAL
                                    setColor(Color.rgb(17,107,101))
                                    setStroke(dp(3), Color.WHITE)
                                }
                                elevation = dp(3).toFloat()
                                setOnClickListener {
                                    if (ids.size > 1 && map.cameraPosition.zoom < 18) {
                                        map.animateCamera(CameraUpdateFactory.newLatLngZoom(point, map.cameraPosition.zoom+2))
                                    } else {
                                        setResult(RESULT_OK, Intent().putExtra("pin",ids.first()))
                                        finish()
                                    }
                                }
                            }
                            overlay.addView(marker, FrameLayout.LayoutParams(dp(42), dp(42)))
                            markers.add(marker to point)
                        }
                        positionMarkers()
                    }
                    val regroup = Runnable {
                        if (!frame.pinching) draw()
                    }
                    val refreshNames = Runnable {
                        if (!frame.pinching && view != null && !isFinishing && surface.width > 0) {
                            labels.refresh(map, markers.map { it.second }, overviewVisible == true && fallbackIds.isNotEmpty())
                        }
                    }
                    fun updateNames() {
                        if (frame.pinching) return
                        labels.removeCallbacks(refreshNames)
                        labels.postDelayed(refreshNames, 100)
                    }
                    surface.addOnDidFinishRenderingFrameListener(
                        MapView.OnDidFinishRenderingFrameListener { _, _, _ -> frame.frameDrawn() }
                    )
                    surface.addOnDidBecomeIdleListener { updateNames() }
                    map.addOnCameraMoveStartedListener {
                        overlay.removeCallbacks(regroup)
                        labels.removeCallbacks(refreshNames)
                        labels.visibility = View.INVISIBLE
                    }
                    map.addOnCameraMoveListener { positionMarkers() }
                    frame.map = map
                    frame.onSettled = {
                        rememberCamera()
                        // Pinch completion and MapLibre idle may arrive in the same frame.
                        overlay.removeCallbacks(regroup)
                        overlay.postOnAnimation(regroup)
                        updateNames()
                    }
                    map.addOnCameraIdleListener { if (!frame.pinching) frame.onSettled?.invoke() }
                    surface.post { draw(); updateNames() }
                }
            }
        } catch (_: Exception) { fail() } catch (_: LinkageError) { fail() }
    }
    override fun onStart() { super.onStart(); view?.onStart() }
    override fun onResume() { super.onResume(); view?.onResume() }
    override fun onPause() { view?.onPause(); super.onPause() }
    override fun onStop() { view?.onStop(); super.onStop() }
    override fun onLowMemory() { super.onLowMemory(); view?.onLowMemory() }
    override fun onDestroy() { view?.onDestroy(); view = null; super.onDestroy() }
    override fun onSaveInstanceState(out: Bundle) { super.onSaveInstanceState(out); view?.onSaveInstanceState(out) }
}

// Use the system typeface for every language, including CJK. MapLibre supplies
// visible tile features, so the label layer also works with no glyph endpoint.
private class MapLabels(activity: Activity) : View(activity) {
    private data class Caption(val name: String, val x: Float, val y: Float, val size: Float, val color: Int)
    private val countyName = Regex("(县|区|旗|镇|乡|街道)$")
    private val captions = mutableListOf<Caption>()
    private val font = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        textAlign = Paint.Align.CENTER
        strokeJoin = Paint.Join.ROUND
    }
    private val scale = resources.displayMetrics.density

    fun refresh(map: MapLibreMap, pins: List<LatLng>, underlay: Boolean) {
        val bounds = RectF(0f, 0f, width.toFloat(), height.toFloat())
        val projection = map.projection
        val reserved = pins.map {
            val p = projection.toScreenLocation(it)
            val r = 24 * scale
            RectF(p.x-r, p.y-r, p.x+r, p.y+r)
        }.toMutableList()
        reserved.add(RectF(width - 64*scale, height - 116*scale, width.toFloat(), height.toFloat()))
        captions.clear()
        val seen = mutableSetOf<String>()
        val zoom = map.cameraPosition.zoom
        val area = width / scale * (height / scale)
        val limit = (area / when {
            zoom < 7 -> 15000f
            zoom < 10 -> 10800f
            zoom < 13 -> 6800f
            else -> 5000f
        }).toInt().coerceIn(4, 48)
        val named = Expression.any(Expression.has("name:zh"), Expression.has("name"))
        fun layer(id: String, color: Int, size: Float) {
            // queryRenderedFeatures copies geometries onto the UI thread.
            if (captions.size >= limit) return
            val features = if (underlay) map.queryRenderedFeatures(bounds, named, id, "overview-$id")
                else map.queryRenderedFeatures(bounds, named, id)
            for (feature in features) {
                if (captions.size >= limit) break
                val name = (feature.getStringProperty("name:zh") ?: feature.getStringProperty("name"))?.trim() ?: continue
                if (name.isBlank() || name.length > 22 || seen.contains(name)) continue
                if (id == "label-places") {
                    val kind = feature.getStringProperty("kind")
                    val visible = when (kind) {
                        "country" -> zoom < 5
                        "state" -> zoom >= 3 && zoom < 6
                        "city" -> zoom >= 5 && (zoom >= 8 || !countyName.containsMatchIn(name))
                        "town" -> zoom >= 10
                        "village", "neighbourhood" -> zoom >= 14
                        else -> zoom >= 11
                    }
                    if (!visible) continue
                }
                val geometry = feature.geometry()
                val points = when (geometry) {
                    is Point -> listOf(geometry)
                    is LineString -> geometry.coordinates()
                    is MultiLineString -> geometry.coordinates().maxByOrNull { it.size }
                    else -> null
                } ?: continue
                if (points.isEmpty()) continue
                val a = points[(points.size - 1) / 2]
                val b = points[points.size / 2]
                val pt = projection.toScreenLocation(LatLng((a.latitude()+b.latitude())/2, (a.longitude()+b.longitude())/2))
                font.textSize = size * scale
                val dx = font.measureText(name) / 2 + (if (zoom < 10) 10 else 6) * scale
                val dy = font.textSize * 0.84f
                val box = RectF(pt.x-dx, pt.y-dy, pt.x+dx, pt.y+dy)
                if (!bounds.contains(box) || reserved.any { RectF.intersects(it, box) }) continue
                reserved.add(box)
                seen.add(name)
                captions.add(Caption(name, pt.x, pt.y-(font.ascent()+font.descent())/2, font.textSize, color))
            }
        }
        if (zoom >= 10) layer("label-water", Color.rgb(24,85,121), 15f)
        layer("label-places", Color.rgb(53,78,93), 13f)
        if (zoom >= 12) layer("major_road", Color.rgb(107,94,89), 12f)
        if (zoom >= 13) layer("label-pois", Color.rgb(23,91,72), 12f)
        if (zoom >= 13) layer("minor", Color.rgb(117,104,98), 11f)
        visibility = VISIBLE
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        for (caption in captions) {
            font.textSize = caption.size
            font.style = Paint.Style.STROKE
            font.strokeWidth = 3f * scale
            font.color = Color.WHITE
            canvas.drawText(caption.name, caption.x, caption.y, font)
            font.style = Paint.Style.FILL
            font.color = caption.color
            canvas.drawText(caption.name, caption.x, caption.y, font)
        }
    }
}
