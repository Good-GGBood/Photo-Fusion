package local.photofusion.mobile

import android.app.Activity
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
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
import java.util.concurrent.Executors
import org.maplibre.android.MapLibre
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.maps.*

private data class Pin(val coords: LatLng, val count: Int)
private data class Session(val archive: File, val pins: List<Pin>, val zh: Boolean, val center: LatLng, val zoom: Double)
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
                else promise.resolve(data?.getIntExtra("pin", -1) ?: -1)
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
                            session = Session(file, pins, zh, LatLng(lat,lon), zoom)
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
            val frame = FrameLayout(this)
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
                val style = assets.open("atlas-style.json").bufferedReader().use { it.readText() }
                    .replace("LOCAL_ARCHIVE", data.archive.absolutePath)
                val home = CameraUpdateFactory.newLatLngZoom(data.center, (data.zoom - 1).coerceIn(0.0,18.0))
                map.moveCamera(home)
                bar.addView(button(tr("回到初始", "Reset")) { map.animateCamera(home) })
                map.setStyle(Style.Builder().fromJson(style)) {
                    if (isFinishing || view == null) return@setStyle
                    status.text = tr("离线照片地图", "Offline map")
                    // Keep photo counts tappable independently of glyph loading and label collisions.
                    val markers = mutableListOf<Pair<TextView, LatLng>>()
                    fun positionMarkers() {
                        if (view == null) return
                        val projection = map.projection
                        for ((marker, coords) in markers) {
                            val pt = projection.toScreenLocation(coords)
                            marker.translationX = pt.x - dp(21)
                            marker.translationY = pt.y - dp(21)
                        }
                    }
                    fun draw() {
                        if (isFinishing || view == null) return
                        val cells = mutableMapOf<Pair<Int,Int>, MutableList<Int>>()
                        val projection = map.projection
                        data.pins.forEachIndexed { i,pin ->
                            val p = projection.toScreenLocation(pin.coords)
                            if (p.x >= -dp(20) && p.x <= surface.width + dp(20) &&
                                p.y >= -dp(20) && p.y <= surface.height + dp(20)) {
                                cells.getOrPut((p.x.toInt()/dp(46)) to (p.y.toInt()/dp(46))) { mutableListOf() }.add(i)
                            }
                        }
                        overlay.removeAllViews()
                        markers.clear()
                        for (ids in cells.values) {
                            val total = ids.sumOf { data.pins[it].count }
                            val point = data.pins[ids.first()].coords
                            val marker = TextView(this@PhotoFusionMapActivity).apply {
                                text = if (total > 999) "999+" else total.toString()
                                gravity = Gravity.CENTER
                                setTextColor(Color.WHITE)
                                setTypeface(typeface, android.graphics.Typeface.BOLD)
                                textSize = if (total > 99) 12f else 15f
                                contentDescription = tr("${total} 张照片", "${total} photos")
                                background = GradientDrawable().apply {
                                    shape = GradientDrawable.OVAL
                                    setColor(Color.rgb(15,102,87))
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
                    val refreshNames = Runnable {
                        if (view != null && !isFinishing && surface.width > 0) {
                            labels.refresh(map, markers.map { it.second })
                        }
                    }
                    fun updateNames() {
                        labels.removeCallbacks(refreshNames)
                        labels.postDelayed(refreshNames, 100)
                    }
                    surface.addOnDidBecomeIdleListener { updateNames() }
                    map.addOnCameraMoveStartedListener {
                        labels.removeCallbacks(refreshNames)
                        labels.visibility = View.INVISIBLE
                    }
                    map.addOnCameraMoveListener { positionMarkers() }
                    map.addOnCameraIdleListener { draw(); updateNames() }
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
    private val captions = mutableListOf<Caption>()
    private val font = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        textAlign = Paint.Align.CENTER
        strokeJoin = Paint.Join.ROUND
    }
    private val scale = resources.displayMetrics.density

    fun refresh(map: MapLibreMap, pins: List<LatLng>) {
        val bounds = RectF(0f, 0f, width.toFloat(), height.toFloat())
        val projection = map.projection
        val reserved = pins.map {
            val p = projection.toScreenLocation(it)
            val r = 24 * scale
            RectF(p.x-r, p.y-r, p.x+r, p.y+r)
        }.toMutableList()
        captions.clear()
        val seen = mutableSetOf<String>()
        val named = Expression.any(Expression.has("name:zh"), Expression.has("name"))
        fun layer(id: String, color: Int, size: Float) {
            val features = map.queryRenderedFeatures(bounds, named, id)
            for (feature in features) {
                if (captions.size >= 48) break
                val name = (feature.getStringProperty("name:zh") ?: feature.getStringProperty("name"))?.trim() ?: continue
                if (name.isBlank() || name.length > 22 || seen.contains(name)) continue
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
                val dx = font.measureText(name) / 2 + 6 * scale
                val dy = font.textSize * 0.84f
                val box = RectF(pt.x-dx, pt.y-dy, pt.x+dx, pt.y+dy)
                if (!bounds.contains(box) || reserved.any { RectF.intersects(it, box) }) continue
                reserved.add(box)
                seen.add(name)
                captions.add(Caption(name, pt.x, pt.y-(font.ascent()+font.descent())/2, font.textSize, color))
            }
        }
        val zoom = map.cameraPosition.zoom
        if (zoom >= 8) layer("label-water", Color.rgb(24,85,121), 15f)
        layer("label-places", Color.rgb(64,79,88), 14f)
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
