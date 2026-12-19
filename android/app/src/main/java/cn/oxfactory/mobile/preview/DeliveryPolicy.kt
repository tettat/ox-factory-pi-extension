package cn.oxfactory.mobile.preview

/** The business POST starts only after every image has been finalized. A failed
 * image preparation can therefore resume its original upload IDs without
 * replaying an employee message. Anything after POST remains receipt-only. */
fun deliveryFailurePhase(phase:String,hasImages:Boolean,error:Exception):String {
    if(phase=="preparing" && hasImages)return "upload_failed"
    val uncertain=phase!="preparing" && (error !is HubFailure || error.uncertain ||
        error.code in listOf("FACTORY_OPERATION_FAILED","DELIVERY_UNCERTAIN_REVIEW_REQUIRED","COMMAND_EXPIRED") ||
        error.status>=500 || error.status in listOf(401,404,408))
    return if(uncertain) "uncertain" else "failed"
}
fun canResumeImageUpload(delivery:Delivery)=delivery.phase=="upload_failed" &&
    runCatching {org.json.JSONArray(delivery.files).length()>0 && org.json.JSONObject(delivery.envelope).str("action")=="talk.send"}.getOrDefault(false)
fun deliveryUploadFraction(delivery:Delivery):Float? = runCatching {
    val upload=org.json.JSONObject(delivery.result).optJSONObject("upload")?:return@runCatching null
    val total=upload.optLong("total");val sent=upload.optLong("sent")
    if(total<=0 || sent<0 || sent>total)null else sent.toFloat()/total
}.getOrNull()
