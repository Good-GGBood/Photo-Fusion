package local.photofusion.mobile

import ai.onnxruntime.*
import android.content.Context
import android.net.Uri
import java.io.*
import java.net.URL
import java.nio.*
import java.nio.channels.FileChannel
import java.security.MessageDigest
import java.util.zip.ZipInputStream
import javax.net.ssl.HttpsURLConnection
import org.json.JSONObject

internal class MissingModels : IOException()

/** The signed APK pins each asset. No filenames, executable code or hashes from an import. */
internal class PhoneModels(private val context: Context) : Closeable {
    private val expected = JSONObject(context.assets.open("phone-models.json").bufferedReader().use { it.readText() })
    val revision = expected.getString("cn_vision.onnx").take(10)
    private val dir = File(context.noBackupFilesDir, "visual-v1").apply { mkdirs() }
    private val bundled = context.assets.list("phone-ai")?.toSet().orEmpty()
    private val env by lazy { OrtEnvironment.getEnvironment() }
    private val sessions = mutableMapOf<String, OrtSession>()
    private fun source(name: String) = File(dir, expected.getString(name))
    fun ready(name: String) = name in bundled || source(name).isFile
    fun requireAll(names: List<String>) {
        if (!names.all(::ready)) throw MissingModels()
    }

    private fun install(name: String, input: InputStream) {
        val file = source(name)
        val part = File(dir, "pending")
        val digest = MessageDigest.getInstance("SHA-256")
        try {
            part.outputStream().use { stream ->
                val buf = ByteArray(65536)
                var count = 0
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    count += n
                    require(count <= 110_000_000)
                    digest.update(buf, 0, n)
                    stream.write(buf, 0, n)
                }
            }
            require(hex(digest.digest()) == expected.getString(name))
            check(part.renameTo(file))
        } finally { part.delete() }
    }

    fun importPack(uri: Uri) {
        require(uri.scheme == "content")
        ZipInputStream(BufferedInputStream(requireNotNull(context.contentResolver.openInputStream(uri)))).use { zip ->
            var bytes = 0L
            var entries = 0
            val buffer = ByteArray(65536)
            while (true) {
                val entry = zip.nextEntry ?: break
                require(++entries < 16000)
                val name = entry.name.removePrefix("assets/phone-ai/")
                if (expected.has(name) && !ready(name)) install(name, zip)
                while (true) {
                    val n = zip.read(buffer)
                    if (n < 0) break
                    bytes += n
                    require(bytes < 750_000_000L)
                }
            }
        }
        requireAll(expected.keys().asSequence().toList())
    }

    // No implicit requests, cookies, phone queries or media. Optional self-hosted HTTPS mirror.
    fun download(names: List<String>, mirror: String) {
        val face = "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/"
        val ocr = "https://modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/"
        val clip = "https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main/onnx/"
        val upstream = mapOf(
            "tokenizer.json" to "https://huggingface.co/openai/clip-vit-base-patch32/resolve/main/tokenizer.json",
            "text_model.onnx" to clip+"text_model_quantized.onnx",
            "vision_model.onnx" to clip+"vision_model_quantized.onnx",
            "yunet.onnx" to face+"face_detection_yunet/face_detection_yunet_2023mar.onnx",
            "sface.onnx" to face+"face_recognition_sface/face_recognition_sface_2021dec.onnx",
            "det.onnx" to ocr+"det/ch_PP-OCRv5_det_mobile.onnx",
            "rec.onnx" to ocr+"rec/ch_PP-OCRv5_rec_mobile.onnx"
        )
        for (name in names.filterNot(::ready)) {
            val url = if (mirror.isBlank()) requireNotNull(upstream[name])
                else mirror.trimEnd('/') + "/" + name
            val request = URL(url).openConnection() as HttpsURLConnection
            try {
                request.connectTimeout = 15000
                request.readTimeout = 45000
                require(request.responseCode == 200 && request.url.protocol == "https")
                request.inputStream.use { install(name, it) }
            } finally { request.disconnect() }
        }
    }

    fun json(name: String): String = (if (name in bundled) context.assets.open("phone-ai/$name")
        else source(name).inputStream()).bufferedReader().use { it.readText() }

    private fun session(name: String): OrtSession = sessions.getOrPut(name) {
        OrtSession.SessionOptions().use { opts ->
            opts.setIntraOpNumThreads(2)
            opts.setInterOpNumThreads(1)
            opts.setMemoryPatternOptimization(false)
            opts.setCPUArenaAllocator(false)
            if (name in bundled) {
                context.assets.openFd("phone-ai/$name").use { fd ->
                    FileInputStream(fd.fileDescriptor).channel.use { channel ->
                        env.createSession(channel.map(FileChannel.MapMode.READ_ONLY, fd.startOffset, fd.length), opts)
                    }
                }
            } else env.createSession(source(name).absolutePath, opts)
        }
    }

    fun run(name: String, data: FloatArray, h: Int, w: Int): Map<String, FloatArray> {
        val model = session(name)
        OnnxTensor.createTensor(env, FloatBuffer.wrap(data), longArrayOf(1,3,h.toLong(),w.toLong())).use { tensor ->
            model.run(mapOf(model.inputNames.first() to tensor)).use { outputs ->
                return outputs.associate { entry ->
                    val buffer = (entry.value as OnnxTensor).floatBuffer
                    entry.key to FloatArray(buffer.remaining()).also { buffer.get(it) }
                }
            }
        }
    }

    fun text(query: String, chinese: Boolean): FloatArray {
        val tokenizer = JSONObject(json(if (chinese) "cn_tokenizer.json" else "tokenizer.json")).getJSONObject("model")
        val vocab = tokenizer.getJSONObject("vocab")
        val ids = if (chinese) {
            val result = mutableListOf(101L)
            val words = Regex("[\\p{IsHan}]|[a-z0-9]+|[^\\s]").findAll(query.lowercase())
            for (word in words) {
                val s = word.value
                var start = 0
                val tokens = mutableListOf<Long>()
                while (start < s.length) {
                    var end = s.length
                    while (end > start) {
                        val key = (if (start == 0) "" else "##") + s.substring(start, end)
                        if (vocab.has(key)) { tokens.add(vocab.getLong(key)); break }
                        end--
                    }
                    if (start == end) { tokens.clear(); tokens.add(100L); break }
                    start = end
                }
                result.addAll(tokens)
            }
            result.take(127) + 102L
        } else {
            val merges = tokenizer.getJSONArray("merges")
            val ranks = (0 until merges.length()).associateBy { merges.getString(it) }
            val result = mutableListOf(49406L)
            val words = Regex("'s|'t|'re|'ve|'m|'ll|'d|[\\p{L}]+|[\\p{N}]|[^\\s\\p{L}\\p{N}]+")
            for (word in words.findAll(query.lowercase())) {
                val symbols = word.value.map { it.toString() }.toMutableList()
                symbols[symbols.lastIndex] += "</w>"
                while (symbols.size > 1) {
                    var best = Int.MAX_VALUE
                    var pair = -1
                    for (i in 0 until symbols.lastIndex) {
                        val rank = ranks[symbols[i]+" "+symbols[i+1]] ?: continue
                        if (rank < best) { pair = i; best = rank }
                    }
                    if (pair < 0) break
                    val a = symbols[pair]
                    val b = symbols[pair+1]
                    var i = 0
                    while (i < symbols.lastIndex) {
                        if (symbols[i] == a && symbols[i+1] == b) {
                            symbols[i] = a+b
                            symbols.removeAt(i+1)
                        }
                        i++
                    }
                }
                for (s in symbols) result.add(vocab.optLong(s,49407L))
            }
            result.take(76) + 49407L
        }
        val name = if (chinese) "cn_text.onnx" else "text_model.onnx"
        val model = session(name)
        try {
            OnnxTensor.createTensor(env, LongBuffer.wrap(ids.toLongArray()), longArrayOf(1,ids.size.toLong())).use { tensor ->
                model.run(mapOf(model.inputNames.first() to tensor)).use { out ->
                    val buffer = (out[0] as OnnxTensor).floatBuffer
                    return normalized(FloatArray(buffer.remaining()).also { buffer.get(it) })
                }
            }
        } finally { sessions.remove(name)?.close() }
    }

    override fun close() {
        sessions.values.forEach { it.close() }
        sessions.clear()
    }
}

internal fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }
