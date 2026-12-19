package cn.oxfactory.mobile.preview

import android.content.Context
import android.graphics.BitmapFactory
import android.util.AtomicFile
import android.util.Base64
import java.io.File
import java.security.MessageDigest
import org.json.JSONObject

fun validAvatarHash(value:String)=value.matches(Regex("[a-f0-9]{64}"))
fun avatarBytesValid(bytes:ByteArray, hash:String):Boolean = validAvatarHash(hash) && bytes.size in 12..16384 &&
    String(bytes,0,4,Charsets.US_ASCII)=="RIFF" && String(bytes,8,4,Charsets.US_ASCII)=="WEBP" &&
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") {"%02x".format(it)}==hash

private fun avatarDimensionsValid(bytes:ByteArray):Boolean {
    val bounds=BitmapFactory.Options().apply {inJustDecodeBounds=true}
    BitmapFactory.decodeByteArray(bytes,0,bytes.size,bounds)
    return bounds.outWidth in 1..256 && bounds.outHeight in 1..256
}

private fun verifiedAvatarBytes(file:File):ByteArray? = runCatching {
    if(!file.isFile || file.length() !in 12..16384)return@runCatching null
    file.readBytes().takeIf {avatarBytesValid(it,file.nameWithoutExtension) && avatarDimensionsValid(it)}
}.getOrNull()

fun decodeAvatarFile(path:String) = verifiedAvatarBytes(File(path))?.let {BitmapFactory.decodeByteArray(it,0,it.size)}

/** Apply only within the account/device and current hash observed by the recipient state. */
fun HubUiState.withAvatarFiles(account:String,device:String,files:Map<String,String>):HubUiState {
    if(this.account!=account || selected!=device)return this
    val hashes=workers.associate {it.id to it.avatar}
    return copy(avatarFiles=(avatarFiles+files).filter { (id,path)->
        val hash=hashes[id].orEmpty()
        validAvatarHash(hash) && File(path).name=="$hash.webp"
    })
}

/** Private, account/device-scoped, content-addressed thumbnails. No arbitrary URL fetch. */
class AvatarStore(private val context:Context) {
    private fun path(account:String,device:String,hash:String):File {
        require(validAvatarHash(hash))
        return File(context.filesDir,"avatars/${conversationScope(account,device,"avatars")}/$hash.webp")
    }
    fun cached(account:String,device:String,hash:String):File? {
        if(!validAvatarHash(hash))return null
        val file=path(account,device,hash)
        return file.takeIf {verifiedAvatarBytes(it)!=null}
    }
    fun save(account:String,device:String,asset:JSONObject):File {
        val hash=asset.str("hash");val data=asset.str("data")
        require(asset.str("mimeType")=="image/webp" && data.length<=21848)
        val bytes=Base64.decode(data,Base64.NO_WRAP)
        require(avatarBytesValid(bytes,hash))
        require(avatarDimensionsValid(bytes))
        val file=path(account,device,hash).apply {parentFile!!.mkdirs()};val atomic=AtomicFile(file);val out=atomic.startWrite()
        try {out.write(bytes);atomic.finishWrite(out)}catch(e:Exception){atomic.failWrite(out);throw e}
        return file
    }
}
