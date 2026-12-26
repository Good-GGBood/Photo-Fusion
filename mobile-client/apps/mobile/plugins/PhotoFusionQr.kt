package local.photofusion.mobile

import android.app.Activity
import android.content.Intent
import android.graphics.BitmapFactory
import android.net.Uri
import com.facebook.react.bridge.*
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import com.journeyapps.barcodescanner.ScanOptions
import java.util.concurrent.Executors

/** Explicit camera activity or one user-selected image. Return text only, never follow a link. */
class PhotoFusionQr(private val app: ReactApplicationContext) : ReactContextBaseJavaModule(app) {
    override fun getName() = "PhotoFusionQr"
    private val io = Executors.newSingleThreadExecutor()
    private var pending: Promise? = null
    private var request = 0
    private val listener = object : BaseActivityEventListener() {
        override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
            if (requestCode != request) return
            val promise = pending ?: return
            pending = null
            if (resultCode != Activity.RESULT_OK) {
                if (data?.getBooleanExtra("MISSING_CAMERA_PERMISSION", false) == true)
                    promise.reject("permission", "Camera permission denied")
                else promise.resolve(null)
                return
            }
            if (requestCode == CAMERA) {
                val text = data?.getStringExtra("SCAN_RESULT")
                if (text == null || text.length > 100) promise.reject("invalid", "Invalid code")
                else promise.resolve(text)
                return
            }
            val uri = data?.data
            if (uri == null || uri.scheme != "content" || uri.authority == app.packageName + ".FileSystemFileProvider") {
                promise.reject("invalid", "Invalid image")
                return
            }
            io.execute {
                try { promise.resolve(readImage(uri)) }
                catch (_: Exception) { promise.reject("invalid", "No readable QR code") }
            }
        }
    }

    init { app.addActivityEventListener(listener) }

    @ReactMethod
    fun scan(fromImage: Boolean, prompt: String, promise: Promise) {
        app.runOnUiQueueThread {
            val activity = app.currentActivity
            if (activity == null || activity.isFinishing || pending != null) {
                promise.reject("unavailable", "Scanner unavailable")
                return@runOnUiQueueThread
            }
            try {
                val intent = if (fromImage) Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "image/*"
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                } else ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                    .setBeepEnabled(false).setBarcodeImageEnabled(false)
                    .setPrompt(prompt).setOrientationLocked(false).createScanIntent(activity)
                pending = promise
                request = if (fromImage) IMAGE else CAMERA
                activity.startActivityForResult(intent, request)
            } catch (_: Exception) {
                pending = null
                promise.reject("unavailable", "Cannot open scanner")
            }
        }
    }

    private fun readImage(uri: Uri): String {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        app.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
        require(options.outWidth in 1..20000 && options.outHeight in 1..20000)
        options.inJustDecodeBounds = false
        while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize.coerceAtLeast(1) > 2048)
            options.inSampleSize = options.inSampleSize.coerceAtLeast(1) * 2
        val image = requireNotNull(app.contentResolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, options)
        })
        val w = image.width
        val h = image.height
        val pixels = try {
            require(w in 1..2048 && h in 1..2048)
            IntArray(w*h).also { image.getPixels(it, 0, w, 0, 0, w, h) }
        } finally { image.recycle() }
        val luminance = RGBLuminanceSource(w, h, pixels)
        val bitmap = BinaryBitmap(HybridBinarizer(luminance))
        return QRCodeReader().decode(bitmap, mapOf(DecodeHintType.TRY_HARDER to true)).text
            .also { require(it.length <= 100) }
    }

    override fun invalidate() {
        app.removeActivityEventListener(listener)
        pending = null
        io.shutdownNow()
        super.invalidate()
    }

    private companion object {
        const val CAMERA = 27461
        const val IMAGE = 27462
    }
}
