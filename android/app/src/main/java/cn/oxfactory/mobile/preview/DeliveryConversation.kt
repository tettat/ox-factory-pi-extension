package cn.oxfactory.mobile.preview

import org.json.JSONObject

data class DeliveryConversation(val question:MessageEntry,val answers:List<MessageEntry>,val replyJobId:String)

/** Only explicit request/job IDs associate a reply. Never choose the latest
 * employee answer or match by text: both can belong to a different question. */
fun deliveryConversation(delivery:Delivery,entries:List<MessageEntry>):DeliveryConversation {
    val request=runCatching {JSONObject(delivery.result).obj("request")}.getOrDefault(JSONObject())
    val question=entries.firstOrNull {it.human && it.kind=="request" && it.id=="request:${request.str("id")}"}
        ?: MessageEntry("delivery:${delivery.id}",delivery.text,delivery.created,true,"request",request.str("status"),request.str("jobId"),request.arr("attachments").toString())
    var jobId=question.jobId
    val visited=mutableSetOf<String>()
    while(jobId.isNotBlank() && visited.add(jobId) && visited.size<=16) {
        val candidates=entries.filter {it.kind=="steer" && it.relatedJobId==jobId}.map {it.jobId}.filter {it.isNotBlank()}.distinct()
        val explicit=entries.firstOrNull {it.kind=="reply" && it.jobId==jobId}?.relatedJobId.orEmpty()
        val next=explicit.ifBlank {candidates.singleOrNull().orEmpty()}
        if(next.isBlank() || next in visited)break
        jobId=next
    }
    return DeliveryConversation(question,conversationEntries(entries).filter {!it.human && it.jobId.isNotBlank() && it.jobId==jobId},jobId)
}
