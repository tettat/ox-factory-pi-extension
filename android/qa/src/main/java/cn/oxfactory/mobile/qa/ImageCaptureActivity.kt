package cn.oxfactory.mobile.qa

import android.app.Activity
import android.content.Intent
import android.graphics.BitmapFactory
import android.os.Bundle
import android.widget.ImageView
import android.widget.TextView
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest

/** Test-only ordinary image-viewer target. Reads only the URI permission granted
 * by the frozen product; never accesses the product database or credentials. */
class ImageCaptureActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val dir=File(filesDir,"qa-public-image").apply {mkdirs()}
        setContentView(TextView(this).apply {text="正在验证合成图片"})
        Thread {
            try {
                check(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
                val c=JSONObject(File(dir,"config.json").readText())
                check(c.optBoolean("fixture")&&c.getString("worker")=="qa-cf-native-image-only")
                val uri=checkNotNull(intent.data)
                check(intent.action==Intent.ACTION_VIEW&&uri.scheme=="content"&&uri.authority=="cn.oxfactory.mobile.files")
                check(intent.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION!=0)
                val digest=MessageDigest.getInstance("SHA-256");var count=0L
                contentResolver.openInputStream(uri)!!.use {input->val buffer=ByteArray(65536);while(true){val n=input.read(buffer);if(n<0)break;count+=n;check(count<=50L*1024*1024);digest.update(buffer,0,n)}}
                val sha=digest.digest().joinToString(""){(it.toInt() and 255).toString(16).padStart(2,'0')}
                check(count==c.getLong("imageBytes")&&sha==c.getString("imageSha256"))
                val bounds=BitmapFactory.Options().apply {inJustDecodeBounds=true}
                contentResolver.openInputStream(uri)!!.use {BitmapFactory.decodeStream(it,null,bounds)}
                check(bounds.outWidth==4096&&bounds.outHeight==4265)
                val bitmap=contentResolver.openInputStream(uri)!!.use {BitmapFactory.decodeStream(it,null,BitmapFactory.Options().apply {inSampleSize=8})}
                checkNotNull(bitmap)
                val old=File(dir,"viewed.json").takeIf {it.isFile}?.let {JSONObject(it.readText()).optInt("opens") }?:0
                File(dir,"viewed.json").writeText(JSONObject().put("opens",old+1).put("bytes",count).put("sha256",sha).put("width",bounds.outWidth).put("height",bounds.outHeight).put("uriGrantOnly",true).toString())
                runOnUiThread {setContentView(ImageView(this).apply {contentDescription="50 MiB 验收图片";scaleType=ImageView.ScaleType.FIT_CENTER;setImageBitmap(bitmap)})}
            }catch(e:Exception){
                File(dir,"viewer-error.json").writeText(JSONObject().put("error",e.javaClass.simpleName).toString())
                runOnUiThread {setContentView(TextView(this).apply {text="图片验收失败"})}
            }
        }.start()
    }
}
