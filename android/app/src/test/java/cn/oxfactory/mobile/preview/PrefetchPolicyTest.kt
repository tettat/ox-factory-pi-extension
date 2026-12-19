package cn.oxfactory.mobile.preview

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class PrefetchPolicyTest {
    private val time="2026-11-02T00:00:00Z"
    private fun device(state:String="running",updated:String=time,tokens:Int=1):HubDevice {
        val w=json("id" to "w","name" to "员工","status" to "running","lastInteractionAt" to time,"unreadCount" to 1,"tokenToday" to json("total" to tokens))
        val j=json("id" to "j","worker" to "w","status" to state,"createdAt" to time,"updatedAt" to updated)
        return HubDevice("pc","工厂",true,"owner",json("workers" to JSONArray(listOf(w)),"jobs" to JSONArray(listOf(j))))
    }
    private fun candidate(d:HubDevice)=previewCandidate(d,d.workers.single())
    @Test fun tokenAndDirectoryHeartbeatDoNotCauseConversationDownloads() {
        assertEquals(candidate(device()).revision,candidate(device(tokens=2000)).revision)
        val c=candidate(device());assertFalse(previewDue(PreviewRecord(c.revision,c.terminalRevision,10000),c,11000))
    }
    @Test fun runningHeartbeatIsThrottledButTerminalTransitionIsImmediate() {
        val c=candidate(device());val r=PreviewRecord(c.revision,c.terminalRevision,10000)
        assertFalse(previewDue(r,candidate(device(updated="2026-11-02T00:00:01Z")),12000))
        assertTrue(previewDue(r,candidate(device("completed","2026-11-02T00:00:01Z")),12000))
        assertTrue(previewDue(r,c,71000))
    }
    @Test fun staleStreamingDetailCannotBeRecordedAsFreshAfterCompletion() {
        val old=device();val done=device("completed","2026-11-02T00:00:01Z")
        val detail=json("worker" to old.snapshot.arr("workers").getJSONObject(0),"jobs" to old.snapshot.arr("jobs"))
        assertTrue(detailBehindSnapshot(detail,done,"w"))
        detail.put("jobs",done.snapshot.arr("jobs"));assertFalse(detailBehindSnapshot(detail,done,"w"))
    }
    @Test fun failuresBackOffAndForegroundResumesWithoutBackgroundFlooding() {
        val c=candidate(device());val r=previewFailed(PreviewRecord(attemptAt=10000),10000)
        assertFalse(previewDue(r,c,15000));assertTrue(previewDue(r,c,21000))
        assertEquals(30000L,syncDelayMillis(false,true,0));assertEquals(4500L,syncDelayMillis(true,true,0))
        assertEquals(120000L,syncDelayMillis(false,false,8))
        assertEquals(r,PreviewRecord.from(r.toJson()))
    }
    private fun rotation(foreground:Boolean,count:Int,slots:Int,priorities:List<Int> = List(count){0}):List<String> {
        var now=100_000L
        val candidates=(0 until count).map {PreviewCandidate("w$it","r$it","t$it",true,1000L-it,priorities[it])}
        val records=candidates.associate {it.worker to previewObserved(PreviewRecord(),now)}.toMutableMap()
        return (0 until slots).map {
            val next=selectPreviewCandidate(candidates,records,now,foreground)?:error("Eligible employee missing")
            records[next.worker]=PreviewRecord(next.revision,next.terminalRevision,now,now)
            now+=if(foreground)16_000L else 61_000L
            next.worker
        }
    }
    @Test fun backgroundHeartbeatDoesNotStarveUnfetchedWorkers() {
        val seen=rotation(false,8,8)
        assertEquals("Every known worker gets an initial preview at the existing budget",8,seen.toSet().size)
    }
    @Test fun foregroundBudgetRotationReachesAllActiveWorkers() {
        assertEquals(12,rotation(true,12,12).toSet().size)
    }
    @Test fun priorityIsPreferredButDoesNotPermanentlyStarveMutedWorker() {
        val seen=rotation(false,3,18,listOf(0,1,3))
        assertEquals("w0",seen.first())
        assertTrue("Lower-priority unread messages must eventually be cached",seen.count {it=="w2"}>=2)
    }
    @Test fun queueAgeSurvivesPollsAndSerializationWithoutChangingBackoff() {
        val first=previewObserved(PreviewRecord(),100_000L)
        assertEquals(100_000L,first.queuedAt)
        assertEquals(first,previewObserved(PreviewRecord.from(first.toJson()),200_000L))
        val old=PreviewRecord("r","t",100_000L,100_000L,retryAt=300_000L,failures=2)
        assertEquals(old,previewObserved(old,200_000L))
        assertEquals(0L,PreviewRecord.from(json("revision" to "legacy")).queuedAt)
    }
    @Test fun completionGetsABoundedHeadStartButCannotStarveOlderBacklog() {
        val now=1_000_000L
        val done=PreviewCandidate("done","new","terminal-new",false,now,0)
        val other=PreviewCandidate("other","same","same",true,now-1,0)
        val recent=mapOf("done" to PreviewRecord("old","terminal-old",now-10_000,now-10_000),
            "other" to PreviewRecord("same","same",now-61_000,now-61_000))
        assertEquals("done",selectPreviewCandidate(listOf(done,other),recent,now,true)?.worker)
        assertEquals("done",selectPreviewCandidate(listOf(done,other),recent,now,false)?.worker)
        val old=recent+ ("other" to PreviewRecord("same","same",now-500_000,now-500_000))
        assertEquals("other",selectPreviewCandidate(listOf(done,other),old,now,false)?.worker)
    }
    @Test fun fairnessDoesNotBypassRetryOrRecentAttemptGuardsAndKeepsScopesSeparate() {
        val now=1_000_000L
        val a=PreviewCandidate("same-id","new","new",false,now,0)
        val b=PreviewCandidate("other","b","b",true,now-1,3)
        val accountA=mapOf(a.worker to PreviewRecord("old","old",now-100_000,now-100_000,retryAt=now+1),
            b.worker to PreviewRecord("b","b",now-100_000,now-100_000))
        assertEquals("other",selectPreviewCandidate(listOf(a,b),accountA,now,false)?.worker)
        val accountB=mapOf(a.worker to PreviewRecord(queuedAt=now-200_000))
        assertEquals("same-id",selectPreviewCandidate(listOf(a,b),accountB,now,false)?.worker)
        assertNull(selectPreviewCandidate(listOf(a),mapOf(a.worker to PreviewRecord(attemptAt=now-1)),now,true))
        assertEquals(now+1,accountA.getValue(a.worker).retryAt)
    }
}
