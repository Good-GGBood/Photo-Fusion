package local.photofusion.mobile

import android.app.Activity
import android.app.KeyguardManager
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.view.Gravity
import android.view.WindowManager
import android.widget.*
import java.io.File
import java.security.KeyStore
import java.util.UUID
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Private copies only. No export, share intent, media scan, backup or image cache. */
class PrivatePhotos : Activity() {
    private val worker = Executors.newSingleThreadExecutor()
    private val directory by lazy { File(noBackupFilesDir,"vault1").apply { mkdirs() } }
    private val chinese by lazy { resources.configuration.locales[0].language == "zh" }
    private fun label(zh: String,en: String) = if (chinese) zh else en
    private var unlocked = false
    private var preview: Bitmap? = null
    private lateinit var image: ImageView
    private lateinit var title: TextView
    private var files = emptyList<File>()
    private var index = 0
    private var busy = false

    @Suppress("DEPRECATION")
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(Color.BLACK)
            val pad = (48*resources.displayMetrics.density).toInt()
            setPadding(10,pad,10,pad)
        }
        title = TextView(this).apply { textSize = 17f; gravity = Gravity.CENTER }
        image = ImageView(this).apply { scaleType = ImageView.ScaleType.FIT_CENTER }
        layout.addView(title)
        layout.addView(image,LinearLayout.LayoutParams(-1,0,1f))
        val actions = LinearLayout(this)
        fun button(zh: String,en: String,action: () -> Unit) {
            actions.addView(Button(this).apply { text = label(zh,en); setOnClickListener { action() } })
        }
        button("上一张","Previous") { show(index-1) }
        button("锁定","Lock") { lock() }
        button("下一张","Next") { show(index+1) }
        layout.addView(actions)
        setContentView(layout)
        val guard = getSystemService(KeyguardManager::class.java)
        val auth = guard.createConfirmDeviceCredentialIntent(label("私密相册","Private photos"),null)
        if (!guard.isDeviceSecure || auth == null) {
            title.text = label("请先设置系统锁屏密码","Set a device screen lock first")
        } else if (state == null) startActivityForResult(auth,441)
        else finish()
    }

    @Deprecated("Activity handles only the system lock challenge")
    override fun onActivityResult(code: Int, result: Int, data: Intent?) {
        super.onActivityResult(code,result,data)
        if (code!=441 || result!=RESULT_OK) { finish(); return }
        unlocked = true
        val add = intent.getLongExtra("add",-1)
        intent.removeExtra("add")
        busy = true
        worker.execute {
            try {
                if (add>=0) save(add)
                val stored = directory.listFiles().orEmpty().filter { it.extension=="pf" }.sortedByDescending { it.lastModified() }
                runOnUiThread {
                    if (unlocked) {
                        files = stored
                        busy = false
                        if (files.isEmpty()) title.text = label("从照片大图中点锁形图标添加副本","Tap the lock on a photo to add a copy")
                        else show(0)
                    }
                }
            } catch (_: Exception) { failed() }
        }
    }

    private fun key(create: Boolean): SecretKey {
        val alias = "private-photos-v1"
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(alias,null) as? SecretKey)?.let { return it }
        check(create && directory.listFiles().orEmpty().none { it.extension=="pf" })
        val builder = KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(true)
        if (Build.VERSION.SDK_INT>=30) builder.setUserAuthenticationParameters(60,KeyProperties.AUTH_DEVICE_CREDENTIAL)
        else {
            @Suppress("DEPRECATION")
            builder.setUserAuthenticationValidityDurationSeconds(60)
        }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore")
        generator.init(builder.build())
        return generator.generateKey()
    }

    private fun save(id: Long) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE,key(true)) }
        val file = File(directory,UUID.randomUUID().toString()+".pf")
        val temp = File(directory,file.name+".tmp")
        try {
            temp.outputStream().buffered().use { stream ->
                require(cipher.iv.size==12)
                stream.write(cipher.iv)
                requireNotNull(contentResolver.openInputStream(photoUri(id))).use { input ->
                    val buf = ByteArray(65536)
                    var length = 0
                    while (true) {
                        val n = input.read(buf)
                        if (n<0) break
                        length += n
                        require(length<=24*1024*1024)
                        cipher.update(buf,0,n)?.let { stream.write(it) }
                    }
                    require(length>0)
                    buf.fill(0)
                }
                stream.write(cipher.doFinal())
            }
            check(temp.renameTo(file))
        } finally { temp.delete() }
    }

    private fun show(next: Int) {
        if (!unlocked || busy || next !in files.indices) return
        busy = true
        index = next
        val file = files[index]
        worker.execute {
            try {
                val data = file.readBytes()
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.DECRYPT_MODE,key(false),GCMParameterSpec(128,data,0,12))
                val plain = cipher.doFinal(data,12,data.size-12)
                val photo = try {
                    val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeByteArray(plain,0,plain.size,opts)
                    opts.inJustDecodeBounds = false
                    opts.inSampleSize = 1
                    while (maxOf(opts.outWidth,opts.outHeight)/opts.inSampleSize>2048) opts.inSampleSize *= 2
                    requireNotNull(BitmapFactory.decodeByteArray(plain,0,plain.size,opts))
                } finally { plain.fill(0) }
                runOnUiThread {
                    if (unlocked) {
                        image.setImageBitmap(photo)
                        preview?.recycle()
                        preview = photo
                        title.text = label("私密副本","Private copies")+"  "+(index+1)+" / "+files.size
                        busy = false
                    } else photo.recycle()
                }
            } catch (_: Exception) { failed() }
        }
    }

    private fun failed() = runOnUiThread {
        if (unlocked) {
            image.setImageDrawable(null)
            title.text = label("无法处理，请重新解锁并检查原片和空间（单张上限 24 MB）",
                "Unlock again and check access and free space. Max 24 MB per photo.")
        }
    }
    private fun lock() {
        unlocked = false
        image.setImageDrawable(null)
        preview?.recycle()
        preview = null
        finish()
    }
    override fun onPause() {
        if (unlocked) lock()
        super.onPause()
    }
    override fun onDestroy() {
        worker.shutdownNow()
        super.onDestroy()
    }
}
