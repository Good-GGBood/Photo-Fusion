package local.photofusion.mobile

import java.io.File
import java.io.RandomAccessFile
import java.io.DataOutputStream
import java.io.IOException

/** Offsets are into an isolated share-cache copy. Never edit camera-roll files.
 * Android Motion Photo 1.0, https://developer.android.com/media/platform/motion-photo-format
 */
internal object MotionMedia {
    data class Motion(val stillEnd: Long, val videoStart: Long, val xmp: List<LongRange>)

    // JPEG markers can contain EXIF thumbnails (including their own EOI).
    // Skip all length-delimited blocks and handle stuffed bytes and progressive scans.
    private fun jpeg(file: File): Pair<Long, List<LongRange>> {
        val motionXmp = mutableListOf<LongRange>()
        file.inputStream().buffered(65536).use { input ->
            var offset = 0L
            fun byte(): Int {
                val value = input.read()
                if (value == -1) throw IOException("Truncated JPEG")
                offset++
                return value
            }
            if (byte() != 255 || byte() != 216) throw IOException("Expected JPEG")
            val pixels = ByteArray(32768)
            var scan = false
            while (true) {
                if (scan) {
                    while (true) {
                        input.mark(pixels.size)
                        val n = input.read(pixels)
                        if (n < 1) throw IOException("Truncated JPEG scan")
                        var i = 0
                        while (i < n) {
                            if (pixels[i].toInt() == -1) {
                                if (i + 1 == n || (pixels[i+1].toInt() != 0 &&
                                    (pixels[i+1].toInt() and 255) !in 208..215)) break
                                i++
                            }
                            i++
                        }
                        if (i == n) { offset += n; continue }
                        input.reset()
                        if (input.skip(i + 1L) != i + 1L) throw IOException("Short scan")
                        offset += i + 1L
                        break
                    }
                } else if (byte() != 255) throw IOException("Expected marker")
                var marker = byte()
                while (marker == 255) marker = byte()
                if (marker == 217) return offset to motionXmp
                if (marker == 0 || marker == 1 || marker in 208..215) continue
                val start = offset - 2
                val length = (byte() shl 8) + byte() - 2
                if (length < 0) throw IOException("Invalid JPEG segment")
                if (marker == 225) {
                    val segment = ByteArray(length)
                    var read = 0
                    while (read < length) {
                        val n = input.read(segment, read, length - read)
                        if (n <= 0) throw IOException("Truncated metadata")
                        read += n
                    }
                    val text = String(segment, Charsets.ISO_8859_1)
                    if (text.startsWith("http://ns.adobe.com/") &&
                        ("MotionPhoto" in text || "MicroVideo" in text)) {
                        motionXmp.add(start until offset + length)
                    }
                } else {
                    var left = length.toLong()
                    while (left > 0) {
                        val skipped = input.skip(left)
                        if (skipped <= 0) throw IOException("Truncated JPEG segment")
                        left -= skipped
                    }
                }
                offset += length
                scan = marker == 218
            }
        }
    }

    // Look for a video container after the primary JPEG. Also covers legacy
    // MicroVideo offsets, Samsung padding and gain-map JPEGs before the clip.
    private fun movieAfter(input: RandomAccessFile, start: Long): Long? {
        val buf = ByteArray(65536)
        var pos = start
        while (pos + 12 <= input.length()) {
            input.seek(pos)
            val n = input.read(buf)
            if (n < 12) break
            for (i in 4..n - 8) {
                if (buf[i].toInt() != 102 || buf[i+1].toInt() != 116 ||
                    buf[i+2].toInt() != 121 || buf[i+3].toInt() != 112) continue
                val box = pos + i - 4
                input.seek(box)
                if (input.readInt() in 12..4096) return box
            }
            pos += n - 11
        }
        return null
    }

    fun inspect(file: File, mime: String): Motion? {
        if (mime == "image/jpeg") {
            RandomAccessFile(file, "r").use { input ->
                if (file.length() < 4) throw IOException("Short JPEG")
                val (end, xmp) = jpeg(file)
                val video = movieAfter(input, end)
                if (video != null || (xmp.isNotEmpty() && end < file.length()))
                    return Motion(end, video ?: -1, xmp)
            }
        } else if (mime in listOf("image/heic", "image/heif", "image/avif")) {
            // A motion video in an ISO image is inside a top-level mpvd box.
            RandomAccessFile(file, "r").use { f ->
                var pos = 0L
                while (pos <= f.length() - 8) {
                    f.seek(pos)
                    var size = f.readInt().toLong() and 0xffffffffL
                    val type = f.readInt()
                    if (size == 1L) size = f.readLong()
                    if (type == 0x6d707664) return Motion(pos, f.filePointer, emptyList())
                    if (pos > 0 && type == 0x66747970) return Motion(pos, pos, emptyList())
                    if (size == 0L) break
                    if (size < f.filePointer - pos || size > f.length() - pos) {
                        val video = movieAfter(f, pos)
                        if (video != null) return Motion(video, video, emptyList())
                        break
                    }
                    pos += size
                }
            }
        }
        return null
    }

    fun still(file: File, motion: Motion) {
        // Keep the compressed pixels and EXIF, without the motion XMP or any audio/video.
        RandomAccessFile(file, "rw").use { f ->
            val buffer = ByteArray(65536)
            var read = 0L
            var write = 0L
            fun keep(end: Long) {
                if (read == write) { read = end; write = end; return }
                while (read < end) {
                    val count = minOf(buffer.size.toLong(), end - read).toInt()
                    f.seek(read)
                    f.readFully(buffer, 0, count)
                    f.seek(write)
                    f.write(buffer, 0, count)
                    read += count
                    write += count
                }
            }
            for (range in motion.xmp) {
                keep(range.first)
                read = range.last + 1
            }
            keep(motion.stillEnd)
            f.setLength(write)
        }
    }

    // Export a desktop JPEG + MP4 pair as one standard, playable Motion Photo.
    fun combine(jpeg: File, movie: File, output: File) {
        val xml = """<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description xmlns:Camera="http://ns.google.com/photos/1.0/camera/" xmlns:Container="http://ns.google.com/photos/1.0/container/" xmlns:Item="http://ns.google.com/photos/1.0/container/item/" Camera:MotionPhoto="1" Camera:MotionPhotoVersion="1" Camera:MotionPhotoPresentationTimestampUs="-1">
<Container:Directory><rdf:Seq>
<rdf:li rdf:parseType="Resource"><Container:Item Item:Mime="image/jpeg" Item:Semantic="Primary"/></rdf:li>
<rdf:li rdf:parseType="Resource"><Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto" Item:Length="${movie.length()}"/></rdf:li>
</rdf:Seq></Container:Directory></rdf:Description></rdf:RDF></x:xmpmeta>"""
        val xmp = ("http://ns.adobe.com/xap/1.0/\u0000" + xml).toByteArray()
        DataOutputStream(output.outputStream().buffered()).use { out ->
            jpeg.inputStream().use { image ->
                if (image.read() != 255 || image.read() != 216) throw IOException("Expected JPEG")
                out.writeShort(0xffd8)
                out.writeShort(0xffe1)
                out.writeShort(xmp.size + 2)
                out.write(xmp)
                image.copyTo(out, 65536)
            }
            movie.inputStream().use { it.copyTo(out, 65536) }
        }
    }
}
