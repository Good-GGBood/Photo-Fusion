package local.photofusion.mobile

import android.content.Context
import android.content.SharedPreferences
import com.facebook.react.bridge.*
import com.facebook.react.modules.network.OkHttpClientProvider
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.net.ssl.*
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject

private fun fingerprint(cert: X509Certificate): String =
    MessageDigest.getInstance("SHA-256").digest(cert.publicKey.encoded)
        .joinToString("") { "%02x".format(it.toInt() and 255) }

private fun local(host: String): Boolean {
    val parts = host.split('.').map { it.toIntOrNull() ?: return false }
    if (parts.size != 4 || parts.any { it !in 0..255 }) return false
    return parts[0] == 10 || (parts[0] == 172 && parts[1] in 16..31) ||
        (parts[0] == 192 && parts[1] == 168)
}

private fun desktop(url: HttpUrl) = local(url.host) && (url.port == 8000 || url.port == 8765)

private fun trustManager(store: KeyStore?): X509TrustManager =
    TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).run {
        init(store)
        trustManagers.filterIsInstance<X509TrustManager>().single()
    }

private fun sockets(trust: X509TrustManager) =
    SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }.socketFactory

// No global changes to Android's trust store. Native media and Expo fetch use this
// same factory. The network interceptor runs on each exchange, including pooled
// connections, and checks the exact destination BEFORE sending request headers.
object PhotoFusionTransport {
    private lateinit var saved: SharedPreferences
    private val system by lazy { trustManager(null) }

    fun install(context: Context) {
        saved = context.getSharedPreferences("pf-encrypted-transport-v1", Context.MODE_PRIVATE)
        OkHttpClientProvider.setOkHttpClientFactory {
            val trust = DesktopTrust()
            OkHttpClientProvider.createClientBuilder()
                .sslSocketFactory(sockets(trust),trust)
                .followSslRedirects(false)
                .eventListener(object : okhttp3.EventListener() {
                    override fun callFailed(call: okhttp3.Call, ioe: IOException) {
                        if (desktop(call.request().url)) {
                            android.util.Log.w("PhotoFusionTLS", "Request failed: " +
                                ioe.javaClass.simpleName + "/" + (ioe.cause?.javaClass?.simpleName ?: "-"))
                        }
                    }
                })
                .addNetworkInterceptor { chain ->
                    val req = chain.request()
                    val url = req.url
                    if (!url.isHttps) throw IOException("Encrypted transport required")
                    // OkHttp's optional chain cleaner only knows platform CAs. Read
                    // the actual TLS peer from this connection, including on reuse.
                    val socket = chain.connection()?.socket() as? SSLSocket
                        ?: throw SSLPeerUnverifiedException("Missing TLS socket")
                    val leaf = socket.session.peerCertificates.firstOrNull() as? X509Certificate
                        ?: throw SSLPeerUnverifiedException("Missing server identity")
                    val pin = fingerprint(leaf)
                    if (desktop(url)) {
                        leaf.checkValidity()
                        if (saved.getString(url.host, null) != pin)
                            throw SSLPeerUnverifiedException("Computer identity not approved")
                    } else if (remembered(pin)) {
                        throw SSLPeerUnverifiedException("Unexpected destination for desktop identity")
                    }
                    val response = chain.proceed(req)
                    if (desktop(url) && response.isRedirect) {
                        response.close()
                        throw IOException("Unexpected computer redirect")
                    }
                    response
                }.build()
        }
    }

    fun remembered(pin: String) = saved.all.containsValue(pin)
    fun pin(host: String) = saved.getString(host, null)

    @Synchronized
    fun remember(host: String, key: String): Boolean {
        val old = pin(host)
        if (old != null && old != key) return false
        return saved.edit().putString(host, key).commit()
    }

    private class DesktopTrust : X509TrustManager {
        override fun getAcceptedIssuers(): Array<X509Certificate> = system.acceptedIssuers
        override fun checkClientTrusted(chain: Array<X509Certificate>, auth: String) =
            system.checkClientTrusted(chain, auth)
        override fun checkServerTrusted(chain: Array<X509Certificate>, auth: String) {
            val leaf = chain.singleOrNull()
            if (leaf == null || !remembered(fingerprint(leaf))) {
                system.checkServerTrusted(chain, auth)
                return
            }
            validateDesktopCertificate(leaf)
        }
    }
}

private fun validateDesktopCertificate(leaf: X509Certificate) {
    leaf.checkValidity()
    if (leaf.basicConstraints >= 0 || leaf.issuerX500Principal != leaf.subjectX500Principal ||
        leaf.extendedKeyUsage?.contains("1.3.6.1.5.5.7.3.1") != true)
        throw CertificateException("Unexpected desktop certificate")
    try { leaf.verify(leaf.publicKey) }
    catch (e: Exception) { throw CertificateException("Invalid desktop signature", e) }
}

// Discovery only: record the public certificate and always reject the handshake.
// Never install this observer on a client which can send application data.
private class ObserveOnly : X509TrustManager {
    var observed: X509Certificate? = null
    override fun getAcceptedIssuers() = emptyArray<X509Certificate>()
    override fun checkClientTrusted(chain: Array<X509Certificate>, auth: String) {
        throw CertificateException("No client authentication")
    }
    override fun checkServerTrusted(chain: Array<X509Certificate>, auth: String) {
        observed = chain.singleOrNull()
        throw CertificateException("Observation only")
    }
}

class PhotoFusionTls(app: ReactApplicationContext) : ReactContextBaseJavaModule(app) {
    override fun getName() = "PhotoFusionTls"
    private val executor = Executors.newFixedThreadPool(3)
    override fun invalidate() { executor.shutdownNow(); super.invalidate() }

    private fun destination(origin: String): HttpUrl {
        val url = origin.toHttpUrl()
        require(url.isHttps && desktop(url) && origin == "https://" + url.host + ":" + url.port)
        return url
    }

    private fun inspectCertificate(url: HttpUrl): X509Certificate {
        val observer = ObserveOnly()
        Socket(Proxy.NO_PROXY).use { socket ->
            socket.connect(InetSocketAddress(url.host,url.port),1800)
            socket.soTimeout = 2100
            (sockets(observer).createSocket(socket,url.host,url.port,true) as SSLSocket).use {
                it.soTimeout = 2100
                try { it.startHandshake() } catch (_: SSLException) { /* rejection is required */ }
            }
        }
        return requireNotNull(observer.observed).also { validateDesktopCertificate(it) }
    }

    // Verify possession of this key on a fresh handshake with normal hostname
    // verification. This isolated client can only ask for public server metadata.
    @ReactMethod
    fun inspect(origin: String, promise: Promise) {
        executor.execute {
            try {
                val url = destination(origin)
                val cert = inspectCertificate(url)
                val hash = fingerprint(cert)
                val old = PhotoFusionTransport.pin(url.host)
                val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
                    load(null)
                    setCertificateEntry("candidate", cert)
                }
                val trust = trustManager(store)
                val probe = OkHttpClient.Builder().sslSocketFactory(sockets(trust),trust)
                    .proxy(Proxy.NO_PROXY).followRedirects(false).followSslRedirects(false)
                    .retryOnConnectionFailure(false).callTimeout(3,TimeUnit.SECONDS).build()
                val gallery = url.port == 8000
                val path = if (gallery) "/api/firsttimesetup/" else "/health"
                val request = Request.Builder().url(origin + path).header("Connection","close").build()
                probe.newCall(request).execute().use { response ->
                    require(response.code == 200)
                    val body = JSONObject(response.peekBody(4096L).string())
                    if (gallery) {
                        require(body.getBoolean("photoFusionHost") && !body.getBoolean("isFirstTimeSetup"))
                    } else {
                        require(body.getString("service") == "photo-fusion-receiver" && body.getBoolean("authenticationRequired"))
                    }
                    promise.resolve(Arguments.createMap().apply {
                        putString("pin",hash)
                        putString("id",response.header("x-photo-fusion-id"))
                        putBoolean("known",PhotoFusionTransport.remembered(hash))
                        putBoolean("changed",old != null && old != hash)
                    })
                }
            } catch (_: Exception) { promise.reject("TLS_PROBE","Unable to verify encrypted connection") }
        }
    }

    @ReactMethod
    fun approve(origin: String, expected: String, promise: Promise) {
        executor.execute {
            try {
                val url = destination(origin)
                val key = fingerprint(inspectCertificate(url))
                // The actual authenticated client rechecks the pin and hostname.
                promise.resolve(key == expected && PhotoFusionTransport.remember(url.host,key))
            } catch (_: Exception) { promise.resolve(false) }
        }
    }
}
