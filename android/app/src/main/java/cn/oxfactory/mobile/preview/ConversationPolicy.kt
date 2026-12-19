package cn.oxfactory.mobile.preview

enum class ConversationLoad(val visibleFeedback: Boolean, val markRead: Boolean) {
    ENTER(true,true), MANUAL(true,true), POLL(false,true), AFTER_SEND(false,true), PREFETCH(false,false)
}

internal val messageChronology=compareBy<MessageEntry> {it.time}
    .thenBy {if(it.human)0 else if(it.kind=="progress")1 else 2}
    .thenBy {it.id.substringAfterLast(':').toLongOrNull() ?: Long.MAX_VALUE}.thenBy {it.id}

fun conversationEntries(entries: List<MessageEntry>):List<MessageEntry> {
    val jobs=entries.filter {it.kind=="reply" && it.jobId.isNotBlank()}.associateBy {it.jobId}
    val streams=entries.filter {it.kind=="progress" && it.text.isNotBlank()}.map {it.jobId}.toSet()
    val requestedJobs=entries.filter {it.human && it.kind=="request"}.map {it.jobId}.filter {it.isNotBlank()}.toSet()
    return entries.mapNotNull {entry->
        val job=jobs[entry.jobId]
        when {
            entry.kind=="mail" -> null
            // Do not invent an assistant message before it has spoken. State is
            // still retained in storage, the directory and the delivery record.
            !entry.human && entry.text.isBlank() && !entry.hasAttachments -> null
            entry.kind=="steer" && entry.relatedJobId in requestedJobs -> null
            entry.kind=="progress" -> {
                if(job!=null && executionIsTerminal(job.state) && !job.progressOnly && !isSteerReceipt(job.text) && (job.text.isNotBlank() || job.hasAttachments)) null
                else entry.copy(state=job?.state ?: entry.state)
            }
            entry.kind=="reply" && entry.jobId in streams && (entry.progressOnly || executionIsActive(entry.state)) -> null
            !entry.human && entry.kind=="reply" && isSteerReceipt(entry.text) -> entry.copy(text="已送达",kind="receipt",full=true)
            else -> entry
        }
    }.sortedWith(messageChronology)
}
fun mailIsSent(entry: MessageEntry, workerId: String, displayName: String = workerId): Boolean =
    entry.sender.ifBlank { entry.state }.let { it == workerId || it == displayName }
fun mailboxEntries(entries: List<MessageEntry>, workerId: String, displayName: String, folder: String): List<MessageEntry> =
    entries.filter { it.kind == "mail" && when(folder) {
        "received" -> it.recipient in listOf(workerId,displayName) || !mailIsSent(it,workerId,displayName)
        "sent" -> mailIsSent(it,workerId,displayName)
        else -> true
    } }.sortedWith(compareByDescending<MessageEntry> { it.time }.thenByDescending { it.id })

fun executionIsActive(state: String) = state in setOf("running","queued","working","busy","thinking","processing")
fun executionIsTerminal(state: String) = state in setOf("completed","done","succeeded","reported","failed","cancelled","canceled")

/** Internal states are never used as user-facing fallback copy. */
fun messageStatusLabel(state: String, human: Boolean = false): String = when(state.lowercase().replace(Regex("[ -]+"),"_")) {
    "steer_accepted", "steered", "steer_delivered" -> "插话已送达"
    "steer_requested", "steering" -> "正在插话"
    "running", "working", "busy", "thinking", "processing" -> if(human) "已送达" else "正在思考"
    "queued", "pending" -> ""
    "accepted", "delivered" -> if(human) "已送达" else "正在处理"
    "completed", "done", "succeeded", "reported" -> if(human) "" else "完成"
    "failed" -> if(human) "未发送" else "执行失败"
    "cancelled", "canceled" -> "已取消"
    else -> ""
}

fun messageStatusLabel(entry:MessageEntry):String = when {
    entry.human && entry.queueState=="cancelled" -> "已取消"
    entry.human && entry.queueState=="queue" -> ""
    entry.human && entry.queueState=="steer" -> "优先插话"
    entry.kind=="receipt" -> ""
    entry.kind=="steer" -> "插话已送达"
    !entry.human && entry.progressOnly && entry.state in setOf("completed","done","succeeded","reported") -> "已结束"
    else -> messageStatusLabel(entry.state,entry.human)
}

const val DEFAULT_CHAT_MODE = "steer"
fun composeMode(value: String) = if(value == "queue") "queue" else DEFAULT_CHAT_MODE

/** Translate only the backend's entire transport notice, never arbitrary English conversation. */
private val steerReceipt=Regex(
    "^Steer[ _-]+accepted(?: for active turn [a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})?[.!]?$",RegexOption.IGNORE_CASE
)
internal fun isSteerReceipt(value:String)=steerReceipt.matches(value.trim())
fun conversationPreview(value: String): String = if(isSteerReceipt(value)) "插话已送达" else value
