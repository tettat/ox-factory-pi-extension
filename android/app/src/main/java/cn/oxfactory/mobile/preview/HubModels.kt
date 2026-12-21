package cn.oxfactory.mobile.preview

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.security.MessageDigest
import java.time.Instant

fun JSONObject.str(key: String, default: String = ""): String = if (isNull(key)) default else optString(key, default)
fun JSONObject.obj(key: String) = optJSONObject(key) ?: JSONObject()
fun JSONObject.arr(key: String) = optJSONArray(key) ?: JSONArray()
fun JSONArray.objects(): List<JSONObject> = (0 until length()).mapNotNull { optJSONObject(it) }
fun json(vararg values: Pair<String, Any?>) = JSONObject().apply { values.forEach { (k,v) -> put(k, v ?: JSONObject.NULL) } }
fun millis(value: String) = runCatching { Instant.parse(value).toEpochMilli() }.getOrDefault(0L)
fun digest(value: String) = MessageDigest.getInstance("SHA-256").digest(value.toByteArray()).joinToString("") { "%02x".format(it) }
// Keep the HTTP exception identical to res/xml/network_security_config.xml.
// It is this explicitly selected home endpoint, not a global cleartext switch.
const val HOME_LAN_HOST = "192.168.50.10"
const val HOME_LAN_HTTP_ORIGIN = "http://192.168.50.10:8443"
fun normalizeHub(input: String): String {
    val u = URI(input.trim())
    val scheme=u.scheme?.lowercase()
    val homeHttp=scheme=="http" && u.host==HOME_LAN_HOST
    require((scheme=="https" || homeHttp) && !u.host.isNullOrBlank() && u.userInfo == null && u.query == null && u.fragment == null && (u.path.isNullOrEmpty() || u.path == "/")) { "请输入 HTTPS 中转地址，或家中局域网 HTTP 地址；不要带路径、账号或参数" }
    require(u.port == -1 || u.port in 1..65535) { "端口无效" }
    val defaultPort=if(scheme=="https") 443 else 80
    return "$scheme://${u.host.lowercase()}${if(u.port == -1 || u.port == defaultPort) "" else ":${u.port}"}"
}
fun accountScope(origin: String, principal: String) = digest(json("hub" to normalizeHub(origin), "principal" to principal).toString())
fun conversationScope(account: String, device: String, worker: String) = digest(JSONArray(listOf(account, device, worker)).toString())

data class HubWorker(val id: String, val name: String, val role: String, val status: String, val backend: String,
    val avatar: String, val activity: Long, val preview: String, val unread: Int, val rawUnread: Int,
    val manager: String?, val attention: String, val effective: String, val tokens: Long) {
    val busy get() = executionIsActive(status)
    companion object {
        fun from(j: JSONObject): HubWorker {
            val manager = j.str("manager").ifBlank { null }
            val attention = j.str("attention", "auto")
            val effective = j.str("effectiveAttention").ifBlank { if(attention != "auto") attention else if(manager == null) "follow" else "mute" }
            return HubWorker(j.str("id"), j.str("name", j.str("id")), j.str("role"), j.str("status"), j.str("backend"), j.str("avatar"),
                millis(j.str("lastInteractionAt")), conversationPreview(j.obj("lastTalkReply").str("contentPreview")),
                if(effective == "follow") j.optInt("humanUnreadCount", j.optInt("unreadCount")) else 0, j.optInt("unreadCount"),
                manager, attention, effective, j.obj("tokenToday").optLong("total"))
        }
    }
}
data class DesktopApproval(
    val requestId: String,
    val name: String,
    val label: String,
    val detail: String,
    val capabilities: List<String>,
    val createdAt: Long,
    val expiresAt: Long
) {
    fun activeAt(nowMillis: Long) = expiresAt > nowMillis
    companion object {
        fun from(j: JSONObject): DesktopApproval? {
            val id = j.str("requestId")
            val exp = j.optLong("expiresAt")
            if (id.isBlank() || exp <= 0L) return null
            val caps = j.arr("capabilities").let { a -> (0 until a.length()).mapNotNull { a.optString(it).takeIf { s -> s.isNotBlank() } } }
            return DesktopApproval(
                requestId = id,
                name = j.str("name"),
                label = j.str("label", "工具授权").ifBlank { "工具授权" },
                detail = j.str("detail"),
                capabilities = caps,
                createdAt = j.optLong("createdAt"),
                expiresAt = exp
            )
        }
    }
}
data class HubDevice(val id: String, val name: String, val online: Boolean, val role: String, val snapshot: JSONObject,
    val accountQuota: Boolean = false, val mobileDiagnostics: Boolean = false, val desktopSessions: Boolean = false) {
    val workers get() = snapshot.arr("workers").objects().map(HubWorker::from)
    val approvals get() = snapshot.arr("desktopApprovals").objects().mapNotNull(DesktopApproval::from)
    fun supports(capability: String) = snapshot.arr("capabilities").let { caps ->
        (0 until caps.length()).any { caps.optString(it) == capability }
    }
    companion object {
        fun from(j: JSONObject): HubDevice {
            val base = HubDevice(j.str("id"), j.str("name"), j.optBoolean("online"), j.str("role"), j.obj("snapshot"))
            return base.copy(
                accountQuota = j.optBoolean("accountQuota") && base.supports("account-quota-v1"),
                mobileDiagnostics = j.optBoolean("mobileDiagnostics"),
                desktopSessions = base.role == "owner" && j.optBoolean("desktopSessions") && base.supports("desktop-sessions-v1")
            )
        }
    }
}
/** Real directory counters, not invented values, when the PC's multi-day scan is unavailable. */
fun snapshotUsage(device: HubDevice): JSONObject? {
    val rows=device.snapshot.arr("workers").objects().filter {it.optJSONObject("tokenToday")!=null}
    if(rows.isEmpty()) return null
    val keys=mapOf("inputTokens" to "input","cachedInputTokens" to "cachedInput","uncachedInputTokens" to "uncachedInput","outputTokens" to "output","totalTokens" to "total")
    val totals=JSONObject();keys.forEach {(to,from)->totals.put(to,rows.sumOf {it.obj("tokenToday").optLong(from).coerceAtLeast(0)})}
    val workers=JSONArray(rows.map {w->json("worker" to w.str("id"),"reported" to JSONObject().apply {keys.forEach {(to,from)->put(to,w.obj("tokenToday").optLong(from).coerceAtLeast(0))}})})
    return json("source" to "directorySnapshot","report" to json("date" to device.snapshot.str("usageDate"),"generatedAt" to device.snapshot.str("observedAt"),"totals" to totals,"workers" to workers),"trend" to json("days" to JSONArray()))
}

data class MessageEntry(val id: String, val text: String, val time: Long, val human: Boolean = false,
    val kind: String = "reply", val state: String = "", val jobId: String = "", val attachments: String = "[]", val full: Boolean = true,
    val sender: String = "", val recipient: String = "", val progressOnly: Boolean = false, val relatedJobId: String = "", val queueState:String="") {
    val hasAttachments get() = runCatching { JSONArray(attachments).objects().isNotEmpty() }.getOrDefault(false)
    fun toJson() = json("id" to id,"text" to text,"time" to time,"human" to human,"kind" to kind,"state" to state,"jobId" to jobId,"attachments" to attachments,"full" to full,"sender" to sender,"recipient" to recipient,"progressOnly" to progressOnly,"relatedJobId" to relatedJobId,"queueState" to queueState)
    companion object { fun from(j: JSONObject) = MessageEntry(j.str("id"), j.str("text"), j.optLong("time"), j.optBoolean("human"),j.str("kind"),j.str("state"),j.str("jobId"),j.str("attachments","[]"),j.optBoolean("full",true),j.str("sender"),j.str("recipient"),j.optBoolean("progressOnly",j.str("kind")=="reply" && executionIsActive(j.str("state"))),j.str("relatedJobId"),j.str("queueState")) }
}
private fun eventMillis(value:String) = value.toLongOrNull()?.coerceAtLeast(0) ?: millis(value)
internal fun jobMessageTime(job:JSONObject,state:String):Long =
    (if(executionIsTerminal(state)) listOf("finishedAt","updatedAt","createdAt") else listOf("createdAt"))
        .firstNotNullOfOrNull {key->eventMillis(job.str(key)).takeIf {it>0}} ?: 0L

/** Public blocks have stable server IDs, including in a tail-only preview.
 * Never key a tail by its array index: that index shifts on every new message. */
internal fun publicMessageEntries(job:JSONObject):List<MessageEntry> = job.arr("publicConversation").objects().mapNotNull {block->
    val type=block.str("type");val id=block.str("id");val text=block.str("text")
    if(id.isBlank() || text.isBlank() || type !in listOf("text","steer")) null else
        MessageEntry("public:$id",text,eventMillis(block.str("time")).takeIf {it>0} ?: millis(job.str("createdAt")),
            human=type=="steer",kind=if(type=="steer")"steer" else "progress",state=job.str("status"),jobId=job.str("id"),
            progressOnly=true,relatedJobId=if(type=="steer")block.str("queuedJobId") else "")
}
fun detailEntries(detail: JSONObject, preview: Boolean = false): List<MessageEntry> {
    val out = linkedMapOf<String,MessageEntry>()
    (detail.arr("talkRequests").objects() + detail.arr("requests").objects()).forEach { r ->
        val e = MessageEntry("request:${r.str("id")}", r.str("message"), millis(r.str("createdAt")), true, "request", r.str("status"), r.str("jobId"), r.arr("attachments").toString(),queueState=r.str("queueState"))
        out[e.id] = e
    }
    val jobs = detail.arr("jobs").objects()
    jobs.forEachIndexed { index, j ->
        val busy = executionIsActive(j.str("status"))
        val public=publicMessageEntries(j)
        public.forEach {out[it.id]=it}
        val live = j.arr("publicConversation").objects().filter { it.str("type") == "text" }.joinToString("\n\n") { it.str("text") }
        val result = j.str("reply").ifBlank { j.str("error").ifBlank { if(busy) "" else j.str("summary") } }
        val progressOnly = busy || (result.isBlank() && j.arr("attachments").objects().isEmpty())
        // Keep a hidden canonical job row as the terminal-state barrier. Actual
        // speech is rendered from its own public block, not concatenated here.
        val content = if(busy && public.any {it.kind=="progress"}) "" else if(busy && live.isNotBlank()) live else result.ifBlank { if(progressOnly && public.isEmpty()) live else "" }
        val e = MessageEntry("job:${j.str("id")}", content, jobMessageTime(j,j.str("status")), kind="reply",state=j.str("status"),jobId=j.str("id"),attachments=j.arr("attachments").toString(),full=if(progressOnly) !preview else j.optBoolean("full",index >= jobs.size-10),progressOnly=progressOnly,
            relatedJobId=if(j.str("deliveryMode")=="steer")j.str("queuedBehind") else "")
        // An empty terminal projection is still a state barrier for cached live
        // text. Persist it, but do not show an empty conversation bubble.
        if(content.isNotBlank() || busy || e.hasAttachments || executionIsTerminal(e.state)) out[e.id] = e
    }
    detail.arr("messages").objects().forEach { m ->
        val e = MessageEntry("message:${m.str("id")}", m.str("content"), millis(m.str("createdAt")), kind="mail",state=m.str("from"),sender=m.str("from"),recipient=m.str("to"))
        out[e.id] = e
    }
    return out.values.sortedWith(messageChronology)
}
fun mergeEntry(old: MessageEntry?, next: MessageEntry): MessageEntry {
    if(old!=null && old.kind in listOf("progress","steer") && next.kind==old.kind) {
        if(executionIsTerminal(old.state) && executionIsActive(next.state))return old
        // A delayed shorter snapshot must not roll back an in-progress block.
        if(old.text.startsWith(next.text) && old.text.length>next.text.length)return next.copy(text=old.text,time=old.time)
    }
    if(old != null && old.kind=="reply" && next.kind=="reply") {
        if(executionIsTerminal(old.state) && executionIsActive(next.state)) return old
        if(executionIsTerminal(next.state)) {
            if(next.progressOnly) {
                val hadContent=old.text.isNotBlank() || old.hasAttachments
                // Never replace an actual final answer with a process-only tail.
                if(executionIsTerminal(old.state) && !old.progressOnly && hadContent) return old
                if(hadContent && ((next.text.isBlank() && !next.hasAttachments) || (old.full && !next.full)))
                    return next.copy(text=old.text,attachments=if(next.hasAttachments)next.attachments else old.attachments,
                        full=old.full,progressOnly=old.progressOnly || executionIsActive(old.state))
            } else if(executionIsActive(old.state) || old.progressOnly) {
                // A real final summary replaces even a longer, fully loaded process.
                return next
            }
        }
    }
    return if(old != null && old.full && !next.full && old.text.isNotBlank()) next.copy(text=old.text,full=true) else next
}

/** A job-detail response may have ended without producing a final answer. */
fun fullReplyEntry(entry:MessageEntry,result:JSONObject):MessageEntry {
    val job=result.obj("job");val state=job.str("status").ifBlank {entry.state}
    val reply=result.str("reply").ifBlank {job.str("error")}
    val files=job.optJSONArray("attachments")?.toString() ?: if(reply.isNotBlank())entry.attachments else "[]"
    val full=entry.copy(text=reply,state=state,attachments=files,full=true,time=jobMessageTime(job,state).takeIf {it>0} ?: entry.time,
        relatedJobId=if(job.str("deliveryMode")=="steer")job.str("queuedBehind").ifBlank {entry.relatedJobId} else entry.relatedJobId)
    return full.copy(progressOnly=executionIsActive(state) || (reply.isBlank() && !full.hasAttachments))
}

fun selectedCachedDevice(devices:List<HubDevice>,requested:String):String =
    requested.takeIf {id->devices.any {it.id==id}} ?: devices.firstOrNull()?.id.orEmpty()

fun HubUiState.withDevices(next:List<HubDevice>,syncedAt:Long):HubUiState {
    val chosen=selectedCachedDevice(next,selected)
    val base=mergeAttention(next).copy(selected=chosen,hasCache=true,lastSync=syncedAt,error="")
    return if(chosen==selected)base else base.copy(activeWorker="",messages=emptyList(),history=ChatHistory(),avatarFiles=emptyMap(),usage=null,usageLoading=false,loadingWorker=false,workerLoadCompletedAt=0)
}

data class LocalAttachment(val id: String, val name: String, val mime: String, val size: Long, val path: String) {
    fun toJson() = json("id" to id,"name" to name,"mime" to mime,"size" to size,"path" to path)
    companion object { fun from(j: JSONObject) = LocalAttachment(j.str("id"),j.str("name"),j.str("mime"),j.optLong("size"),j.str("path")) }
}
data class Delivery(val id: String, val account: String, val device: String, val worker: String, val envelope: String,
    val phase: String, val error: String, val created: Long, val files: String = "[]", val result: String = "{}", val hidden:Boolean=false) {
    val pending get() = phase in listOf("preparing","submitting","accepted")
    val text get() = JSONObject(envelope).obj("body").str("message")
}

data class HubUiState(val endpoint: String = "", val principal: String = "",
    val sessionId: String = "", val account: String = "", val authenticated: Boolean = false, val hasCache: Boolean = false, val loginRequired: Boolean = false,
    val devices: List<HubDevice> = emptyList(), val selected: String = "", val activeWorker: String = "", val messages: List<MessageEntry> = emptyList(),
    val deliveries: List<Delivery> = emptyList(), val refreshing: Boolean = false, val loadingWorker: Boolean = false, val workerLoadCompletedAt: Long = 0L,
    val lastSync: Long = 0L, val error: String = "", val usage: JSONObject? = null, val usageLoading: Boolean = false,
    val theme: String = "paper", val reduceMotion: Boolean = false, val ready: Boolean = false, val chatFont: ChatFont = ChatFont.SYSTEM,
    val avatarFiles: Map<String,String> = emptyMap(), val imageUploads:List<ImageUpload> = emptyList(),val attachmentVersion:Long=0,
    val autoRoute:Boolean=false,val linkBudget:Int=0,val linkUnits:Int=-1,val imageCacheVersion:Long=0,val realtimeEnabled:Boolean=false,val realtimeConnected:Boolean=false,
    val attentionEdits: Map<Pair<String,String>, AttentionEdit> = emptyMap(),
    val resolvingApprovals: Set<String> = emptySet(), val dismissedApprovals: Set<String> = emptySet(), val quota:QuotaPanelState=QuotaPanelState(), val history:ChatHistory=ChatHistory()) {
    val device get() = devices.find { it.id == selected }
    val workers get() = device?.workers ?: emptyList()
    val writable get() = authenticated && device?.online == true && device?.role in listOf("operator","owner") && System.currentTimeMillis()-lastSync < 45000
    fun activeApproval(nowMillis: Long = System.currentTimeMillis()): DesktopApproval? {
        val d = device ?: return null
        if (!authenticated || !d.online || d.role != "owner") return null
        return d.approvals.firstOrNull { it.activeAt(nowMillis) && it.requestId !in dismissedApprovals }
    }
}
