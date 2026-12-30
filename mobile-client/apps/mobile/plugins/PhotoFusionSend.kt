package local.photofusion.mobile

import android.content.ClipData
import android.content.Intent
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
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

/** Only copies of selected, validated media leave through the system chooser.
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
        val items = arrayListOf<Media>()
        val outputs = arrayListOf<Media>()
        var remaining = 0L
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

    private data class Media(val file: File, val mime: String, val motion: MotionMedia.Motion? = null)

    private fun stage(batch: Batch, source: String, origin: String?, auth: String?, companion: Boolean,
                      video: Boolean, name: String): Media {
        val tmp = File(batch.dir, "$name.part")
        fun copy(stream: InputStream) {
            val buffer = ByteArray(65536)
            tmp.outputStream().use { out ->
                while (true) {
                    checkActive(batch)
                    val n = stream.read(buffer)
                    if (n < 0) break
                    batch.remaining -= n
                    if (batch.remaining < 0) throw Failure("space")
                    out.write(buffer, 0, n)
                }
            }
        }
        if (!source.startsWith("https://")) {
            if (companion) throw Failure("denied")
            openLocal(Uri.parse(source)).use { copy(it) }
        } else {
            val url = source.toHttpUrl()
            val path = if (companion) "embedded_media" else "photos"
            if (origin == null || !source.startsWith("$origin/media/$path/") ||
                !url.encodedPath.matches(Regex("/media/$path/[A-Za-z0-9_-]+(?:\\.[A-Za-z0-9]+)?")) ||
                url.username.isNotEmpty() || url.password.isNotEmpty() ||
                url.query != null || url.fragment != null || auth.isNullOrBlank()) throw Failure("denied")
            val request = Request.Builder().url(url).header("Authorization", auth).build()
            val call = client.newCall(request)
            batch.call = call
            checkActive(batch)
            call.execute().use { response ->
                if (response.code == 401 || response.code == 403) throw Failure("denied")
                if (response.code != 200) throw Failure("network")
                val body = response.body ?: throw Failure("network")
                if (body.contentLength() > batch.remaining) throw Failure("space")
                copy(body.byteStream())
            }
            batch.call = null
        }
        checkActive(batch)
        val mime: String
        val ext: String
        var motion: MotionMedia.Motion? = null
        if (video) {
            mime = videoType(tmp)
            ext = when (mime) {
                "video/mp4" -> "mp4"
                "video/quicktime" -> "mov"
                "video/webm" -> "webm"
                "video/3gpp" -> "3gp"
                "video/x-matroska" -> "mkv"
                "video/mp2t" -> "ts"
                else -> throw Failure("format")
            }
        } else {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(tmp.path, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw Failure("format")
            mime = bounds.outMimeType ?: throw Failure("format")
            ext = when (mime) {
                "image/jpeg" -> "jpg"
                "image/png" -> "png"
                "image/gif" -> "gif"
                "image/webp" -> "webp"
                "image/heic", "image/heif" -> "heic"
                "image/avif" -> "avif"
                "image/bmp", "image/x-ms-bmp" -> "bmp"
                else -> throw Failure("format")
            }
            motion = try { MotionMedia.inspect(tmp, mime) } catch (_: IOException) { throw Failure("format") }
        }
        val file = File(batch.dir, "$name.$ext")
        if (!tmp.renameTo(file)) throw Failure("space")
        return Media(file, mime, motion)
    }

    private fun videoType(file: File, offset: Long = 0): String {
        val reader = MediaMetadataRetriever()
        try {
            if (offset < 0 || offset >= file.length()) throw Failure("format")
            file.inputStream().use {
                reader.setDataSource(it.fd, offset, file.length() - offset)
            }
            if (reader.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO) != "yes" ||
                (reader.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0) < 1)
                throw Failure("format")
            val type = reader.extractMetadata(MediaMetadataRetriever.METADATA_KEY_MIMETYPE)
            val header = ByteArray(12)
            file.inputStream().use { it.read(header) }
            val brand = String(header, 4, 8, Charsets.US_ASCII)
            if (brand == "ftypqt  ") return "video/quicktime"
            if (brand.startsWith("ftyp3g")) return "video/3gpp"
            return type ?: throw Failure("format")
        } catch (_: RuntimeException) {
            throw Failure("format")
        } finally { reader.release() }
    }

    private fun fail(batch: Batch, promise: Promise, error: Exception, fallback: String) {
        if (active === batch) active = null
        batch.dir.deleteRecursively()
        promise.reject((error as? Failure)?.code ?: fallback, "Unable to prepare selected media")
    }

    @ReactMethod
    fun prepare(id: String, sources: ReadableArray, videos: ReadableArray, origin: String?, auth: String?, promise: Promise) {
        if (active != null || sources.size() !in 1..100 || sources.size() != videos.size()) {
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
                batch.remaining = minOf(512L * 1024 * 1024, root.usableSpace - 64L * 1024 * 1024)
                val live = Arguments.createArray()
                for (i in 0 until sources.size()) {
                    checkActive(batch)
                    val uri = sources.getString(i) ?: throw Failure("missing")
                    fallback = if (uri.startsWith("https://")) "network" else "missing"
                    val media = stage(batch, uri, origin, auth, false, videos.getBoolean(i), "Media-${i+1}")
                    batch.items.add(media)
                    if (media.motion != null) live.pushInt(i)
                }
                checkActive(batch)
                promise.resolve(live)
            } catch (error: Exception) { fail(batch, promise, error, fallback) }
        }
    }

    // Resolve the choice on the I/O thread. No URI is granted until every
    // selected item is ready and JS rechecks the account before show().
    @ReactMethod
    fun finish(id: String, live: Boolean, companions: ReadableArray, origin: String?, auth: String?, promise: Promise) {
        val batch = active
        if (batch == null || batch.id != id || batch.ready || batch.items.size != companions.size()) {
            promise.reject("cancelled", "Invalid preparation")
            return
        }
        io.execute {
            try {
                for ((i, media) in batch.items.withIndex()) {
                    checkActive(batch)
                    val clip = companions.getString(i).orEmpty()
                    val motion = media.motion
                    if (motion != null) {
                        if (live) {
                            videoType(media.file, motion.videoStart)
                            // Android readers can ignore a motion trailer if the basename
                            // doesn't end with MP. Rename only the private outgoing copy.
                            val named = File(batch.dir, "Motion-${i+1}.MP.${media.file.extension}")
                            if (!media.file.renameTo(named)) throw Failure("space")
                            batch.outputs.add(media.copy(file = named))
                            continue
                        }
                        MotionMedia.still(media.file, motion)
                    } else if (live && clip.isNotEmpty()) {
                        val video = stage(batch, clip, origin, auth, true, true, media.file.nameWithoutExtension)
                        if (media.mime == "image/jpeg" && video.mime == "video/mp4") {
                            if (batch.dir.usableSpace < media.file.length() + video.file.length() + 1048576L)
                                throw Failure("space")
                            val combined = File(batch.dir, "Motion-${i+1}.MP.jpg")
                            MotionMedia.combine(media.file, video.file, combined)
                            batch.outputs.add(Media(combined, "image/jpeg"))
                            media.file.delete()
                            video.file.delete()
                        } else {
                            batch.outputs.add(media)
                            batch.outputs.add(video)
                        }
                        continue
                    }
                    batch.outputs.add(media)
                }
                checkActive(batch)
                batch.ready = true
                promise.resolve(null)
            } catch (error: Exception) { fail(batch, promise, error, "network") }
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
                val uris = batch.outputs.mapTo(ArrayList<Uri>()) {
                    FileProvider.getUriForFile(app, app.packageName + ".FileSystemFileProvider", it.file)
                }
                val formats = batch.outputs.map { it.mime }.distinct()
                val family = formats.map { it.substringBefore('/') }.distinct().singleOrNull()
                val clip = ClipData(title, formats.toTypedArray(), ClipData.Item(uris.first()))
                uris.drop(1).forEach { clip.addItem(ClipData.Item(it)) }
                val send = Intent().apply {
                    type = formats.singleOrNull() ?: if (family != null) "$family/*" else "*/*"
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

    // Only accept an OS-library image identifier, never a path or remote URL.
    @ReactMethod
    fun hasMotionClip(mediaId: String, promise: Promise) {
        val id = mediaId.toLongOrNull()
        if (id == null || id <= 0) { promise.resolve(false); return }
        io.execute {
            try {
                val file = app.contentResolver.openFileDescriptor(photoUri(id), "r")
                    ?: throw IOException("No media descriptor")
                val found = android.os.ParcelFileDescriptor.AutoCloseInputStream(file).use {
                    MotionMedia.hasClip(it.channel)
                }
                promise.resolve(found)
            } catch (_: Exception) {
                // Permission loss or non-seekable storage is not a negative cache hit.
                promise.reject("unavailable", "Cannot inspect this image")
            }
        }
    }

    // Extract only the validated video range into private, short-lived cache.
    // The bridge accepts library IDs, never arbitrary filenames or offsets.
    private val previews = File(app.cacheDir, "motion-preview")
    private val previewFiles = mutableMapOf<String, File>()
    private var previewReady = false

    @ReactMethod
    fun createMotionPreview(mediaId: String, promise: Promise) {
        val id = mediaId.toLongOrNull()
        if (id == null || id <= 0) { promise.reject("unavailable", "Invalid media"); return }
        io.execute {
            val token = UUID.randomUUID().toString()
            val file = File(previews, "$token.mp4")
            try {
                if (!previewReady) {
                    previews.mkdirs()
                    previews.listFiles()?.filter { it.isFile && it.extension == "mp4" }?.forEach { it.delete() }
                    previewReady = true
                }
                if (previewFiles.size >= 3) throw IOException()
                val descriptor = app.contentResolver.openFileDescriptor(photoUri(id), "r") ?: throw IOException()
                android.os.ParcelFileDescriptor.AutoCloseInputStream(descriptor).use { stream ->
                    val input = stream.channel
                    val range = MotionMedia.clipRange(input) ?: throw IOException()
                    val count = range.last - range.first + 1
                    if (count !in 1L..(64L * 1024 * 1024) || previews.usableSpace < count + 16L * 1024 * 1024)
                        throw IOException()
                    file.outputStream().use { output ->
                        var n = 0L
                        while (n < count) {
                            val sent = input.transferTo(range.first + n, count - n, output.channel)
                            if (sent <= 0) throw IOException()
                            n += sent
                        }
                    }
                }
                previewFiles[token] = file
                io.schedule({ previewFiles.remove(token)?.delete() }, 5, TimeUnit.MINUTES)
                val result = Arguments.createMap()
                result.putString("id", token)
                result.putString("uri", Uri.fromFile(file).toString())
                promise.resolve(result)
            } catch (_: Exception) {
                file.delete()
                promise.reject("unavailable", "Motion preview unavailable")
            }
        }
    }

    @ReactMethod
    fun releaseMotionPreview(id: String) {
        io.execute { previewFiles.remove(id)?.delete() }
    }

    override fun invalidate() {
        active?.let { cancel(it.id) }
        io.execute {
            previewFiles.values.forEach { it.delete() }
            previewFiles.clear()
            io.shutdownNow()
        }
        super.invalidate()
    }
}
