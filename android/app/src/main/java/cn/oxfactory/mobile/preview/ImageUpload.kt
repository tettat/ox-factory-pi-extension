package cn.oxfactory.mobile.preview

import org.json.JSONObject

/** A selected image is a durable draft transfer, not a talk request. */
data class ImageUpload(val account:String,val device:String,val worker:String,val file:LocalAttachment,
    val session:String,val phase:String="uploading",val sent:Long=0,val attachment:String="{}",val error:String="",val completedAt:Long=0) {
    val key get()=imageCacheKey(account,device,worker,file.id)
    val ready get()=phase=="ready" && JSONObject(attachment).str("id").isNotBlank()
    fun toJson()=json("account" to account,"device" to device,"worker" to worker,"file" to file.toJson(),
        "session" to session,"phase" to phase,"sent" to sent,"attachment" to attachment,"error" to error,"completedAt" to completedAt)
    companion object {fun from(j:JSONObject)=ImageUpload(j.str("account"),j.str("device"),j.str("worker"),
        LocalAttachment.from(j.obj("file")),j.str("session"),j.str("phase","uploading"),j.optLong("sent"),j.str("attachment","{}"),j.str("error"),j.optLong("completedAt"))}
}

// The factory garbage-collects unattached drafts. Recheck an old draft through
// the same resumable upload ID before submitting a business message.
fun canReuseImageUpload(upload:ImageUpload,now:Long)=upload.ready&&upload.completedAt>0&&now-upload.completedAt in 0..30*60*1000L

fun imageUploadLabel(upload:ImageUpload?):String=when(upload?.phase) {
    "ready" -> "已上传"
    "failed","paused" -> "重试上传"
    else -> "上传中"
}
