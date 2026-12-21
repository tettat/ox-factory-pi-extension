package cn.oxfactory.mobile.preview

import org.json.JSONArray
import org.json.JSONObject

data class PreviewRecord(val revision:String="",val terminalRevision:String="",val fetchedAt:Long=0,
    val attemptAt:Long=0,val retryAt:Long=0,val failures:Int=0,val queuedAt:Long=0) {
    fun toJson()=json("revision" to revision,"terminalRevision" to terminalRevision,"fetchedAt" to fetchedAt,"attemptAt" to attemptAt,"retryAt" to retryAt,"failures" to failures,"queuedAt" to queuedAt)
    companion object { fun from(j:JSONObject)=PreviewRecord(j.str("revision"),j.str("terminalRevision"),j.optLong("fetchedAt"),j.optLong("attemptAt"),j.optLong("retryAt"),j.optInt("failures"),j.optLong("queuedAt")) }
}
data class PreviewCandidate(val worker:String,val revision:String,val terminalRevision:String,val active:Boolean,val activity:Long,val priority:Int)
private fun workerJobs(device:HubDevice,worker:String)=device.snapshot.arr("jobs").objects().filter {it.str("worker")==worker}
private fun revisionRows(rows:List<JSONObject>,fields:List<String>)=JSONArray(rows.sortedBy {it.str("id")}.map {j->JSONArray(fields.map {j.opt(it)?:JSONObject.NULL})})
private fun ended(state:String)=executionIsTerminal(state)||state in listOf("aborted","stale")
fun previewCandidate(device:HubDevice,worker:HubWorker,recent:Boolean=false):PreviewCandidate {
    val jobs=workerJobs(device,worker.id)
    val requests=device.snapshot.arr("requests").objects().filter {it.str("to").ifBlank {it.str("worker")}==worker.id}
    val terminal=revisionRows(jobs.filter {ended(it.str("status"))},listOf("id","status","updatedAt"))
    val revision=digest(JSONArray(listOf("native-preview-v2",worker.activity,worker.preview,worker.status,worker.rawUnread,
        revisionRows(jobs,listOf("id","status","updatedAt")),revisionRows(requests,listOf("id","status","updatedAt","createdAt","jobId")))).toString())
    return PreviewCandidate(worker.id,revision,digest(terminal.toString()),worker.busy||jobs.any {executionIsActive(it.str("status"))},
        (listOf(worker.activity)+jobs.map {millis(it.str("updatedAt",it.str("createdAt")))}+requests.map {millis(it.str("updatedAt",it.str("createdAt")))}).maxOrNull()?:0,
        when {worker.unread>0->0;recent->1;worker.busy->2;worker.rawUnread>0->3;else->4})
}
fun previewDue(record:PreviewRecord?,candidate:PreviewCandidate,now:Long):Boolean {
    if(record==null)return true
    if(record.retryAt>now || record.attemptAt>now-5000)return false
    // Completed jobs bypass the running-heartbeat throttle, so a quiet employee
    // cannot stay stuck showing its old streaming reply for another minute.
    if(record.terminalRevision!=candidate.terminalRevision)return true
    if(candidate.active && record.fetchedAt>0 && now-record.fetchedAt<60_000)return false
    return record.revision!=candidate.revision || candidate.active && now-record.fetchedAt>=60_000
}
fun previewObserved(record:PreviewRecord,now:Long):PreviewRecord =
    if(record.queuedAt==0L && record.attemptAt==0L && record.fetchedAt==0L)record.copy(queuedAt=now) else record

fun selectPreviewCandidate(candidates:List<PreviewCandidate>,records:Map<String,PreviewRecord>,now:Long,foreground:Boolean,visits:Map<String,Int> = emptyMap()):PreviewCandidate? {
    val slot=if(foreground)15_000L else 60_000L
    fun record(c:PreviewCandidate)=records[c.worker] ?: PreviewRecord(queuedAt=now)
    fun score(c:PreviewCandidate):Long {
        val r=record(c)
        val served=maxOf(r.attemptAt,r.fetchedAt).takeIf {it>0} ?: r.queuedAt.takeIf {it>0} ?: now
        val terminal=r.fetchedAt>0 && r.terminalRevision!=c.terminalRevision
        // Priority is a bounded head start, not a permanent queue partition.
        // Persisted first observation and last attempt make cold/quiet workers
        // age past repeated running heartbeats, without adding request slots.
        return served.coerceIn(0,now)+c.priority.coerceIn(0,4)*slot-
            (if(terminal)maxOf(60_000L,2*slot) else 0L)-previewBoost(visits[c.worker]?:0)
    }
    return candidates.filter {previewDue(records[it.worker],it,now)}.minWithOrNull(
        compareBy<PreviewCandidate> {score(it)}
            .thenBy {if(record(it).fetchedAt==0L)0 else 1}
            .thenBy {it.priority}.thenByDescending {it.activity}.thenBy {it.worker})
}

fun previewFailed(record:PreviewRecord,now:Long):PreviewRecord {
    val failures=(record.failures+1).coerceAtMost(6)
    return record.copy(failures=failures,retryAt=now+minOf(120_000L,5000L*(1L shl failures)))
}
fun syncDelayMillis(foreground:Boolean,chatOpen:Boolean,failures:Int):Long {
    val base=if(!foreground)30_000L else if(chatOpen)4500L else 8000L
    return minOf(120_000L,base*(1L shl failures.coerceIn(0,5)))
}
fun detailBehindSnapshot(detail:JSONObject,device:HubDevice,worker:String):Boolean {
    val current=(detail.optJSONArray("jobRevisions") ?: detail.arr("jobs")).objects();val newest=current.maxOfOrNull {millis(it.str("createdAt"))}?:0
    for(next in workerJobs(device,worker)) {
        val old=current.find {it.str("id")==next.str("id")}
        if(old==null) {if(millis(next.str("createdAt"))>newest)return true;continue}
        if(ended(next.str("status")) && !ended(old.str("status")))return true
        if(millis(next.str("updatedAt"))>millis(old.str("updatedAt")))return true
    }
    val old=detail.optJSONObject("worker")?:return true
    val next=device.snapshot.arr("workers").objects().find {it.str("id")==worker}?:return true
    return millis(next.str("lastInteractionAt"))>millis(old.str("lastInteractionAt")) ||
        !executionIsActive(next.str("status")) && executionIsActive(old.str("status"))
}
