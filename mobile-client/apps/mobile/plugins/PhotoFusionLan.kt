package local.photofusion.mobile

import android.content.Context
import android.net.ConnectivityManager
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.*
import com.facebook.react.uimanager.ViewManager
import java.net.Inet4Address
import java.util.ArrayDeque

class PhotoFusionLanPackage : ReactPackage {
    override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> =
        listOf(PhotoFusionLan(context), PhotoFusionTls(context), PhotoFusionSend(context), PhotoFusionQr(context), PhotoFusionMap(context), PhotoFusionAi(context))
    override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> =
        emptyList()
}

/** Only service lookups, no credentials. Serialize resolveService on older Android. */
class PhotoFusionLan(private val app: ReactApplicationContext) : ReactContextBaseJavaModule(app) {
    override fun getName() = "PhotoFusionLan"
    private val main = Handler(Looper.getMainLooper())
    private var active: Search? = null
    private val type = "_photofusion._tcp."
    private val label = Regex("^PhotoFusion-([a-f0-9]{16})(?:[ -]\\(?[0-9]+\\)?)?$")

    @ReactMethod
    fun browse(promise: Promise) {
        main.post {
            active?.finish()
            val nsd = app.getSystemService(Context.NSD_SERVICE) as? NsdManager
            if (nsd == null) promise.resolve(Arguments.createArray())
            else Search(nsd, promise).also { active = it; it.start() }
        }
    }

    override fun invalidate() {
        main.post { active?.finish() }
        super.invalidate()
    }

    private inner class Search(val nsd: NsdManager, val promise: Promise) : NsdManager.DiscoveryListener {
        private val queue = ArrayDeque<NsdServiceInfo>()
        private val names = mutableSetOf<String>()
        private val found = linkedMapOf<String, String>()
        private var resolving = false
        private val timeout = Runnable { finish() }

        fun start() {
            main.postDelayed(timeout, 2900)
            try {
                nsd.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, this)
            } catch (_: RuntimeException) { finish() }
        }

        fun finish() {
            if (active !== this) return
            active = null
            main.removeCallbacks(timeout)
            try { nsd.stopServiceDiscovery(this) } catch (_: RuntimeException) {}
            val list = Arguments.createArray()
            for ((name, ip) in found) {
                val id = label.matchEntire(name)?.groupValues?.get(1) ?: continue
                list.pushMap(Arguments.createMap().apply {
                    putString("address", ip)
                    putString("id", id)
                })
            }
            promise.resolve(list)
        }

        override fun onDiscoveryStarted(kind: String) {}
        override fun onDiscoveryStopped(kind: String) { main.post { finish() } }
        override fun onStartDiscoveryFailed(kind: String, code: Int) { main.post { finish() } }
        override fun onStopDiscoveryFailed(kind: String, code: Int) { main.post { finish() } }
        override fun onServiceLost(info: NsdServiceInfo) {
            main.post { names.remove(info.serviceName); found.remove(info.serviceName) }
        }
        override fun onServiceFound(info: NsdServiceInfo) {
            main.post {
                if (active === this && info.serviceType.trim('.').removeSuffix(".local") == type.trim('.') &&
                    label.matches(info.serviceName) && names.size < 8 && names.add(info.serviceName)) {
                    queue.add(info)
                    next()
                }
            }
        }

        private fun onLink(ip: Inet4Address): Boolean {
            if (!ip.isSiteLocalAddress) return false
            val cm = app.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            return cm.allNetworks.any { network ->
                cm.getLinkProperties(network)?.linkAddresses?.any { link ->
                    val own = link.address
                    val bits = link.prefixLength
                    own is Inet4Address && bits in 1..32 && (0..3).all { index ->
                        val mask = (255 shl (8 - (bits - index * 8).coerceIn(0, 8))) and 255
                        ((own.address[index].toInt() xor ip.address[index].toInt()) and mask) == 0
                    }
                } == true
            }
        }

        @Suppress("DEPRECATION")
        private fun next() {
            if (active !== this || resolving) return
            val item = queue.poll() ?: return
            resolving = true
            try {
                nsd.resolveService(item, object : NsdManager.ResolveListener {
                    override fun onResolveFailed(info: NsdServiceInfo, code: Int) {
                        main.post { resolving = false; next() }
                    }
                    override fun onServiceResolved(info: NsdServiceInfo) {
                        main.post {
                            if (active !== this@Search) return@post
                            resolving = false
                            try {
                                if (info.port == 8000 && item.serviceName in names) {
                                    val ips = if (Build.VERSION.SDK_INT >= 34) info.hostAddresses
                                              else listOfNotNull(info.host)
                                    val ip = ips.filterIsInstance<Inet4Address>().firstOrNull { onLink(it) }
                                    ip?.hostAddress?.let { found[item.serviceName] = it }
                                }
                            } catch (_: RuntimeException) { /* network disappeared */ }
                            next()
                        }
                    }
                })
            } catch (_: RuntimeException) { resolving = false; next() }
        }
    }
}
