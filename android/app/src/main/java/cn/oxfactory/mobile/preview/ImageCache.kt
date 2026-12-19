package cn.oxfactory.mobile.preview

import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest

const val MAX_IMAGE_BYTES=50L*1024*1024
val IMAGE_MIME_TYPES=setOf("image/png","image/jpeg","image/gif","image/webp")
fun imageCacheKey(account:String,device:String,worker:String,id:String)=digest(JSONArray(listOf(account,device,worker,id)).toString())
fun imageSha256(file:File):String {
    val hash=MessageDigest.getInstance("SHA-256")
    file.inputStream().use {stream->val bytes=ByteArray(65536);while(true){val n=stream.read(bytes);if(n<0)break;hash.update(bytes,0,n)}}
    return hash.digest().joinToString(""){"%02x".format(it)}
}

/** App-private verified bytes, no expiry. Never persist server-provided paths.
 * The caller serializes same-image downloads and account cache clearing. */
class ImageCache(private val root:File) {
    private fun accountDirectory(account:String):File {
        require(account.isNotBlank())
        return File(root,digest(account)).also {require(it.canonicalFile.parentFile==root.canonicalFile)}
    }
    private fun dataFile(account:String,key:String)=File(accountDirectory(account),"$key.image")
    private fun metadata(account:String,key:String)=AtomicFile(File(accountDirectory(account),"$key.json"))
    fun temporary():File {
        val pending=File(root,"pending");require(pending.canonicalFile.parentFile==root.canonicalFile)
        check(pending.isDirectory||pending.mkdirs())
        return File.createTempFile("incoming-",".part",pending)
    }
    /** Call once on process start, before starting downloads. Uploads/drafts live elsewhere. */
    fun discardIncomplete() {
        val pending=File(root,"pending")
        if(!pending.isDirectory)return
        require(pending.canonicalFile.parentFile==root.canonicalFile)
        pending.listFiles()?.filter {it.isFile&&it.name.startsWith("incoming-")&&it.name.endsWith(".part")&&it.canonicalFile.parentFile==pending.canonicalFile}?.forEach {it.delete()}
    }
    fun cached(account:String,device:String,worker:String,id:String):Pair<File,String>? {
        if(account.isBlank()||device.isBlank()||worker.isBlank()||id.isBlank())return null
        val key=imageCacheKey(account,device,worker,id);val file=dataFile(account,key);val meta=metadata(account,key)
        return runCatching {
            require(file.isFile&&meta.baseFile.length() in 1..4096)
            val j=JSONObject(String(meta.readFully(),Charsets.UTF_8))
            require(j.optInt("version")==1&&j.str("scope")==key&&j.str("id")==id)
            require(j.str("mime") in IMAGE_MIME_TYPES&&j.optLong("size") in 1..MAX_IMAGE_BYTES&&file.length()==j.optLong("size"))
            require(j.str("sha256").matches(Regex("[a-f0-9]{64}"))&&imageSha256(file)==j.str("sha256"))
            file to j.str("mime")
        }.getOrNull()
    }
    fun legacyFile(account:String,device:String,id:String):File =
        File(root.parentFile,conversationScope(account,device,id)).also {require(it.canonicalFile.parentFile==root.parentFile.canonicalFile)}
    /** Old releases stored raw bytes without a sidecar. Adopt only when a
     * persisted message/delivery in this worker scope supplies the exact SHA. */
    fun adoptLegacy(account:String,device:String,worker:String,id:String,attachment:JSONObject):Pair<File,String>? = runCatching {
        val legacy=legacyFile(account,device,id)
        require(legacy.isFile&&attachment.str("id")==id&&attachment.str("sha256").matches(Regex("[a-f0-9]{64}")))
        require(attachment.optLong("size") in 1..MAX_IMAGE_BYTES&&legacy.length()==attachment.optLong("size"))
        val temp=temporary()
        try {
            legacy.inputStream().use {input->temp.outputStream().use {input.copyTo(it,65536)}}
            val saved=save(account,device,worker,id,temp,attachment);legacy.delete();saved
        } finally {temp.delete()}
    }.getOrNull()
    fun clearLegacy(account:String,device:String,id:String) {
        val file=legacyFile(account,device,id)
        if(file.exists())check(file.isFile&&file.delete()){"图片缓存未完全清除"}
    }
    fun save(account:String,device:String,worker:String,id:String,temp:File,attachment:JSONObject):Pair<File,String> {
        require(device.isNotBlank()&&worker.isNotBlank()&&id.isNotBlank())
        require(temp.canonicalFile.parentFile==File(root,"pending").canonicalFile)
        require(attachment.str("id")==id&&attachment.str("mimeType") in IMAGE_MIME_TYPES)
        val size=attachment.optLong("size");require(size in 1..MAX_IMAGE_BYTES&&temp.length()==size)
        val sha=imageSha256(temp);val expected=attachment.str("sha256")
        require(expected.isBlank()||expected==sha){"图片校验失败"}
        val key=imageCacheKey(account,device,worker,id);val file=dataFile(account,key);val meta=metadata(account,key)
        check(file.parentFile!!.isDirectory||file.parentFile!!.mkdirs())
        // Same-filesystem rename is atomic. A crash between file/metadata writes
        // leaves a detectable miss, never an unverified cache hit.
        require(temp.renameTo(file)){"无法保存图片"}
        val stream=meta.startWrite()
        try {
            stream.write(json("version" to 1,"scope" to key,"id" to id,"size" to size,"mime" to attachment.str("mimeType"),"sha256" to sha).toString().toByteArray())
            meta.finishWrite(stream)
        } catch(e:Exception){meta.failWrite(stream);throw e}
        return file to attachment.str("mimeType")
    }
    fun clear(account:String) {
        val dir=accountDirectory(account)
        if(!dir.exists())return
        val files=checkNotNull(dir.listFiles())
        files.forEach {file->
            require(file.name.matches(Regex("[a-f0-9]{64}\\.(image|json)(\\.(new|bak))?"))&&file.canonicalFile.parentFile==dir.canonicalFile)
            check(file.isFile&&file.delete()){"图片缓存未完全清除"}
        }
        check(dir.delete()){"图片缓存未完全清除"}
    }
}
