package local.photofusion.mobile

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.util.Base64
import android.view.Gravity
import android.widget.*
import com.amap.api.maps.*
import com.amap.api.maps.model.*
import com.amap.api.maps.offlinemap.OfflineMapActivity
import com.facebook.react.bridge.*
import java.net.Proxy
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request

private data class Pin(val lat: Double, val lon: Double, val count: Int)
private class Session(val key: String, val pins: List<Pin>, val zh: Boolean)
@Volatile private var session: Session? = null
private const val REQUEST = 29641

class PhotoFusionMap(private val app: ReactApplicationContext) : ReactContextBaseJavaModule(app) {
    override fun getName() = "PhotoFusionMap"
    // A device can advertise ARM translation even when running an x86-only APK.
    // Resolve the exact library for this process without loading the SDK before consent.
    private val supported by lazy {
        Build.SUPPORTED_ABIS.any { it == "arm64-v8a" || it == "armeabi-v7a" } &&
            (app.classLoader as? dalvik.system.BaseDexClassLoader)?.findLibrary("AMapSDK_MAP_v10_1_700") != null
    }
    private var pending: Promise? = null
    private val listener = object : BaseActivityEventListener() {
        override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
            if (requestCode != REQUEST) return
            val promise = pending ?: return
            pending = null
            session = null
            if (resultCode == Activity.RESULT_FIRST_USER) promise.reject("map", "AMap unavailable")
            else promise.resolve(data?.getIntExtra("pin", -1) ?: -1)
        }
    }
    init { app.addActivityEventListener(listener) }

    // The public signing certificate fingerprint is needed to register the exact app with AMap.
    @Suppress("DEPRECATION")
    @ReactMethod fun identity(promise: Promise) {
        try {
            val pkg = app.packageName
            val cert = app.packageManager.getPackageInfo(pkg, PackageManager.GET_SIGNATURES).signatures!!.first()
            val fingerprint = MessageDigest.getInstance("SHA-1").digest(cert.toByteArray()).joinToString(":") { "%02X".format(it) }
            promise.resolve(Arguments.createMap().apply {
                putBoolean("supported", supported)
                putString("name", pkg)
                putString("sha1", fingerprint)
            })
        } catch (_: Exception) { promise.reject("identity", "Missing app identity") }
    }

    @ReactMethod fun open(key: String, rows: ReadableArray, zh: Boolean, consent: Boolean, promise: Promise) {
        if (!consent || !supported || !key.matches(Regex("[a-zA-Z0-9]{32}"))) {
            promise.reject("configuration", "Check device and key")
            return
        }
        val pins = try {
            List(rows.size()) { i ->
                val row = rows.getArray(i)!!
                Pin(row.getDouble(0), row.getDouble(1), row.getInt(2)).also {
                    require(it.lat in -90.0..90.0 && it.lon in -180.0..180.0 && it.count > 0)
                }
            }
        } catch (_: Exception) { promise.reject("invalid", "Invalid coordinates"); return }
        app.runOnUiQueueThread {
            val activity = app.currentActivity
            if (activity == null || activity.isFinishing || pending != null || session != null) {
                promise.reject("busy", "Map unavailable")
                return@runOnUiQueueThread
            }
            pending = promise
            session = Session(key, pins, zh)
            try {
                activity.startActivityForResult(Intent(activity, PhotoFusionMapActivity::class.java), REQUEST)
            } catch (_: Exception) {
                session = null
                pending = null
                promise.reject("activity", "Map unavailable")
            }
        }
    }

    private val io = Executors.newFixedThreadPool(3)
    private val base by lazy { app.assets.open("base.pmtiles").use { it.readBytes() } }
    private val http by lazy {
        OkHttpClient.Builder().proxy(Proxy.NO_PROXY).followRedirects(false).followSslRedirects(false)
            .callTimeout(18, TimeUnit.SECONDS).build()
    }
    @ReactMethod fun read(edition: String, offset: Double, length: Int, promise: Promise) {
        io.execute {
            try {
                require(length in 1..2097152 && offset in 0.0..1e12 && offset == offset.toLong().toDouble())
                val start = offset.toLong()
                if (edition.isEmpty()) {
                    require(start + length <= base.size)
                    promise.resolve(Base64.encodeToString(base, start.toInt(), length, Base64.NO_WRAP))
                } else {
                    require(edition.matches(Regex("[0-9]{8}")))
                    val span = "$start-${start + length - 1}"
                    val request = Request.Builder().url("https://build.protomaps.com/$edition.pmtiles")
                        .header("Range", "bytes=$span").header("Accept-Encoding", "identity").build()
                    http.newCall(request).execute().use { response ->
                        require(response.code == 206 && response.header("Content-Range")?.startsWith("bytes $span/") == true)
                        val source = response.body!!.source()
                        val bytes = source.readByteArray(length.toLong())
                        require(source.exhausted())
                        promise.resolve(Base64.encodeToString(bytes, Base64.NO_WRAP))
                    }
                }
            } catch (_: Exception) { promise.reject("range", "Map data unavailable") }
        }
    }
    override fun invalidate() {
        app.removeActivityEventListener(listener)
        if (pending != null) session = null
        pending = null
        io.shutdownNow()
        super.invalidate()
    }
}

// Only started by the explicit consent action. No SDK initialization in Application.onCreate.
class PhotoFusionMapActivity : Activity() {
    private var view: MapView? = null
    private lateinit var status: TextView
    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
    private fun fail() { setResult(RESULT_FIRST_USER); finish() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val active = session ?: return finish()
        fun text(zh: String, en: String) = if (active.zh) zh else en
        try {
            MapsInitializer.updatePrivacyShow(this, true, true)
            MapsInitializer.updatePrivacyAgree(this, true)
            MapsInitializer.setApiKey(active.key)
            MapsInitializer.setProtocol(MapsInitializer.HTTPS)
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
                this.text = title
                setTextColor(Color.rgb(15, 92, 79))
                isAllCaps = false
                setOnClickListener { action() }
            }
            bar.addView(button(text("‹ 返回", "‹ Back")) { finish() })
            status = TextView(this).apply {
                gravity = Gravity.CENTER
                this.text = text("高德地图", "AMap")
                setTextColor(Color.DKGRAY)
            }
            bar.addView(status, LinearLayout.LayoutParams(0, -2, 1f))
            bar.addView(button(text("离线城市", "Offline cities")) {
                try { startActivity(Intent(this, OfflineMapActivity::class.java)) }
                catch (_: Exception) { status.text = text("离线服务不可用", "Offline unavailable") }
            })
            val surface = MapView(this)
            view = surface
            layout.addView(surface, LinearLayout.LayoutParams(-1, 0, 1f))
            surface.onCreate(savedInstanceState)
            val map = surface.map
            map.mapType = AMap.MAP_TYPE_NORMAL
            map.showBuildings(false)
            map.setLoadOfflineData(true)
            map.uiSettings.isTiltGesturesEnabled = false
            map.uiSettings.isRotateGesturesEnabled = false
            map.uiSettings.isZoomControlsEnabled = true
            val converter = CoordinateConverter(this).from(CoordinateConverter.CoordType.GPS)
            val pins = active.pins.map { pin ->
                val raw = LatLng(pin.lat, pin.lon)
                if (CoordinateConverter.isAMapDataAvailable(raw.latitude, raw.longitude))
                    converter.coord(raw).convert() ?: raw else raw
            }
            val markers = mutableListOf<Marker>()
            val icons = mutableMapOf<String, BitmapDescriptor>()
            fun draw() {
                if (isFinishing || view == null) return
                val projection = map.projection
                val detail = map.cameraPosition.zoom >= 18f
                val buckets = linkedMapOf<Pair<Int, Int>, MutableList<Int>>()
                pins.forEachIndexed { i, point ->
                    val pixel = projection.toScreenLocation(point) ?: return@forEachIndexed
                    if (pixel.x in -dp(30)..surface.width+dp(30) && pixel.y in -dp(30)..surface.height+dp(30)) {
                        buckets.getOrPut(if (detail) i to 0 else pixel.x / dp(48) to pixel.y / dp(48)) { mutableListOf() }.add(i)
                    }
                }
                markers.forEach { it.remove() }
                markers.clear()
                for (indices in buckets.values) {
                    val count = indices.sumOf { active.pins[it].count }
                    val label = if (count > 999) "999+" else count.toString()
                    val icon = icons.getOrPut(label) {
                        BitmapDescriptorFactory.fromView(TextView(this).apply {
                            this.text = label
                            gravity = Gravity.CENTER
                            textSize = 14f
                            setTextColor(Color.WHITE)
                            setPadding(dp(8), dp(6), dp(8), dp(6))
                            minWidth = dp(40)
                            minHeight = dp(40)
                            background = GradientDrawable().apply {
                                cornerRadius = dp(24).toFloat()
                                setColor(Color.rgb(18, 99, 78))
                                setStroke(dp(2), Color.WHITE)
                            }
                        })
                    }
                    map.addMarker(MarkerOptions().position(pins[indices.first()]).anchor(.5f, .5f).icon(icon))?.let {
                        it.setObject(indices)
                        markers.add(it)
                    }
                }
            }
            map.setOnMarkerClickListener { marker ->
                val indices = (marker.getObject() as? List<*>)?.filterIsInstance<Int>().orEmpty()
                if (indices.size > 1 && map.cameraPosition.zoom < 18f) {
                    map.animateCamera(CameraUpdateFactory.newLatLngZoom(marker.position, map.cameraPosition.zoom + 2))
                } else if (indices.isNotEmpty()) {
                    setResult(RESULT_OK, Intent().putExtra("pin", indices.first()))
                    finish()
                }
                true
            }
            map.setOnCameraChangeListener(object : AMap.OnCameraChangeListener {
                override fun onCameraChange(pos: CameraPosition) {}
                override fun onCameraChangeFinish(pos: CameraPosition) { draw() }
            })
            var loaded = false
            map.setOnMapLoadedListener {
                loaded = true
                status.text = text("高德 · 原生", "AMap SDK")
                draw()
            }
            surface.post {
                if (isFinishing || view == null) return@post
                if (pins.size < 2) map.moveCamera(CameraUpdateFactory.newLatLngZoom(pins.firstOrNull() ?: LatLng(30.25,120.148), 14f))
                else {
                    val bounds = LatLngBounds.builder()
                    pins.forEach { bounds.include(it) }
                    map.moveCamera(CameraUpdateFactory.newLatLngBounds(bounds.build(), dp(42)))
                }
            }
            surface.postDelayed({
                if (!loaded && view != null) status.text = text("检查密钥或网络", "Check key or network")
            }, 15000)
        } catch (_: Exception) { fail() } catch (_: LinkageError) { fail() }
    }
    override fun onResume() { super.onResume(); view?.onResume() }
    override fun onPause() { view?.onPause(); super.onPause() }
    override fun onDestroy() { view?.onDestroy(); view = null; super.onDestroy() }
    override fun onSaveInstanceState(out: Bundle) { super.onSaveInstanceState(out); view?.onSaveInstanceState(out) }
}
