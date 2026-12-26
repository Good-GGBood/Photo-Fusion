package local.photofusion.mobile

import android.content.ClipData
import android.content.Intent
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.core.content.FileProvider
import com.facebook.react.bridge.*
import com.facebook.react.common.LifecycleState
import com.facebook.react.modules.network.OkHttpClientProvider
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Request
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Only copies of selected, decodable images leave through the system chooser.
 * The existing Expo file provider is private. Never grant a prefix or write access.
 */
class PhotoFusionSend(private val app: ReactApplicationContext) : ReactContextBaseJavaModule(app) {
    override fun getName() = "PhotoFusionSend"
    private val io = Executors.newSingleThreadScheduledExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val root = File(app.cacheDir, "outgoing-photos")
    private val lifetime = TimeUnit.HOURS.toMillis(1)
    private val client by lazy {
        // Same pinned client as the viewer. No authenticated redirects or disk cache.
        OkHttpClientProvider.createClient().newBuilder().followRedirects(false)
            .followSslRedirects(false).cache(null).callTimeout(90, TimeUnit.SECONDS).build()
    }
    private class Batch(val id: String, val dir: File) {
        val images = arrayListOf<Pair<Uri, String>>()
        @Volatile var call: Call? = null
        @Volatile var ready = false
    }
    @Volatile private var active: Batch? = null
    private class Failure(val code: String) : IOException()

    init { io.scheduleWithFixedDelay({ purge() }, 0, 15, TimeUnit.MINUTES) }

    private fun purge() {
        val cutoff = System.currentTimeMillis() - lifetime
        root.listFiles()?.filter { it != active?.dir && it.lastModified() < cutoff }
            ?.forEach { it.deleteRecursively() }
    }

    private fun checkActive(batch: Batch) {
        if (active !== batch || Thread.currentThread().isInterrupted) throw Failure("cancelled")
    }

    private fun openLocal(uri: Uri): InputStream {
        return when {
            uri.scheme == "content" && uri.authority == "media" ->
                app.contentResolver.openInputStream(uri) ?: throw Failure("missing")
            uri.scheme == "file" && uri.authority.isNullOrEmpty() -> {
                val file = File(uri.path ?: throw Failure("missing")).canonicalFile
                if (!file.path.startsWith("/storage/") || "/Android/data/" in file.path ||
                    !file.isFile) throw Failure("missing")
                file.inputStream()
            }
            else -> throw Failure("missing")
        }
    }

    private fun copyImage(batch: Batch, source: InputStream, available: Long): Long {
        val tmp = File(batch.dir, "photo.part")
        var size = 0L
        val buffer = ByteArray(64 * 1024)
        tmp.outputStream().use { out ->
            while (true) {
                checkActive(batch)
                val n = source.read(buffer)
                if (n < 0) break
                size += n
                if (size > available) throw Failure("space")
                out.write(buffer, 0, n)
            }
        }
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(tmp.path, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw Failure("format")
        val ext = when (bounds.outMimeType) {
            "image/jpeg" -> "jpg"
            "image/png" -> "png"
            "image/gif" -> "gif"
            "image/webp" -> "webp"
            "image/heic", "image/heif" -> "heic"
            "image/avif" -> "avif"
            "image/bmp", "image/x-ms-bmp" -> "bmp"
            else -> throw Failure("format")
        }
        val name = "Photo-" + (batch.images.size + 1).toString().padStart(3, '0') + "." + ext
        val image = File(batch.dir, name)
        if (!tmp.renameTo(image)) throw Failure("space")
        val uri = FileProvider.getUriForFile(app, app.packageName + ".FileSystemFileProvider", image)
        batch.images.add(uri to bounds.outMimeType)
        return size
    }

    @ReactMethod
    fun prepare(id: String, sources: ReadableArray, origin: String?, auth: String?, promise: Promise) {
        if (active != null || sources.size() !in 1..100) {
            promise.reject("busy", "Invalid or pending batch")
            return
        }
        val batch = Batch(id, File(root, UUID.randomUUID().toString()))
        active = batch
        io.execute {
            var fallback = "missing"
            try {
                checkActive(batch)
                purge()
                if (!batch.dir.mkdirs()) throw Failure("space")
                var remaining = minOf(512L * 1024 * 1024, root.usableSpace - 64L * 1024 * 1024)
                for (index in 0 until sources.size()) {
                    checkActive(batch)
                    if (remaining <= 0) throw Failure("space")
                    val source = sources.getString(index) ?: throw Failure("missing")
                    if (!source.startsWith("https://")) {
                        fallback = "missing"
                        remaining -= openLocal(Uri.parse(source)).use { copyImage(batch, it, remaining) }
                        continue
                    }
                    fallback = "network"
                    val url = source.toHttpUrl()
                    if (origin == null || !source.startsWith("$origin/media/photos/") ||
                        !url.encodedPath.matches(Regex("/media/photos/[A-Za-z0-9_-]+")) ||
                        url.username.isNotEmpty() || url.password.isNotEmpty() ||
                        url.query != null || url.fragment != null || auth.isNullOrBlank())
                        throw Failure("denied")
                    val request = Request.Builder().url(url).header("Authorization", auth).build()
                    val call = client.newCall(request)
                    batch.call = call
                    checkActive(batch)
                    call.execute().use { response ->
                        if (response.code == 401 || response.code == 403) throw Failure("denied")
                        if (response.code != 200) throw Failure("network")
                        val body = response.body ?: throw Failure("network")
                        if (body.contentLength() > remaining) throw Failure("space")
                        remaining -= copyImage(batch, body.byteStream(), remaining)
                    }
                    batch.call = null
                }
                checkActive(batch)
                batch.ready = true
                promise.resolve(null)
            } catch (error: Exception) {
                if (active === batch) active = null
                batch.dir.deleteRecursively()
                // Never surface paths, tokens or transport exception details to the UI.
                promise.reject((error as? Failure)?.code ?: fallback, "Unable to prepare photos")
            }
        }
    }

    @ReactMethod
    fun show(id: String, title: String, promise: Promise) {
        main.post {
            val batch = active
            if (batch == null || batch.id != id || !batch.ready) {
                promise.reject("cancelled", "No prepared batch")
                return@post
            }
            try {
                val activity = app.currentActivity ?: throw Failure("cancelled")
                if (activity.isFinishing || activity.isDestroyed || app.lifecycleState != LifecycleState.RESUMED)
                    throw Failure("cancelled")
                val uris = batch.images.mapTo(ArrayList<Uri>()) { it.first }
                val formats = batch.images.map { it.second }.distinct()
                val clip = ClipData.newUri(app.contentResolver, title, uris.first())
                uris.drop(1).forEach { clip.addItem(ClipData.Item(it)) }
                val send = Intent().apply {
                    type = formats.singleOrNull() ?: "image/*"
                    if (uris.size == 1) {
                        action = Intent.ACTION_SEND
                        putExtra(Intent.EXTRA_STREAM, uris.first())
                    } else {
                        action = Intent.ACTION_SEND_MULTIPLE
                        putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
                    }
                    clipData = clip
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                activity.startActivity(Intent.createChooser(send, title).apply {
                    putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(activity.componentName))
                })
                active = null
                // A recipient can read after the chooser closes. Expire the copy, never its source.
                io.schedule({ batch.dir.deleteRecursively() }, lifetime, TimeUnit.MILLISECONDS)
                promise.resolve(null)
            } catch (error: Exception) {
                cancel(id)
                promise.reject((error as? Failure)?.code ?: "unavailable", "No chooser")
            }
        }
    }

    @ReactMethod
    fun cancel(id: String) {
        val batch = active ?: return
        if (batch.id != id) return
        active = null
        batch.call?.cancel()
        io.execute { batch.dir.deleteRecursively() }
    }

    override fun invalidate() {
        active?.let { cancel(it.id) }
        io.shutdownNow()
        super.invalidate()
    }
}
