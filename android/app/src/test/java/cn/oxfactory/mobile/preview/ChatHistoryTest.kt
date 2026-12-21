package cn.oxfactory.mobile.preview

import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ChatHistoryTest {
    private fun head(rev:String,next:String,keys:List<String>,base:String="")=
        json("revision" to rev,"deltaFrom" to base,"next" to next,"headKeys" to JSONArray(keys))

    @Test fun ongoingChatKeepsPositionAndBridgesGapsAfterOfflineBurst() {
        val initial=ChatHistory(visit=22,before=LocalBoundary(12,"r"))
            .head(head("one","p2",listOf("a","b")))
        val racing=initial.copy(loading=true).head(head("two","p2b",listOf("b","c"),"one"))
        assertEquals("p3",racing.older("p2",json("next" to "p3")).next)
        val reached=initial.older("p2",json("next" to "p3"))
        val live=reached.head(head("two","p2b",listOf("b","c"),"one"))
        assertEquals("p3",live.next)
        assertEquals(initial.before,live.before)
        assertEquals(live,live.older("p2",json("next" to null)))
        assertEquals("gap",live.head(head("three","gap",listOf("d","e"),"two")).next)
        val end=live.copy(before=null).older("p3",json("next" to null))
        assertFalse(end.hasMore)
        assertFalse(end.head(head("three","p2",listOf("b","e"),"two")).hasMore)
    }

    @Test fun wrongBaseAndRepeatingCursorCannotReplaceHistory() {
        val history=ChatHistory(visit=1,next="next",revision="v")
        assertThrows(IllegalArgumentException::class.java){history.head(head("v2","older",listOf("x"),"stale"))}
        assertThrows(IllegalArgumentException::class.java){history.older("next",json("next" to "next"))}
    }

    @Test fun sparseRefreshKeepsEarlierPagesAndMergesTerminalBarriersById() {
        val initial=(1..120).map {i->MessageEntry("request:$i","question",i.toLong(),human=true,kind="request")}
        val live=MessageEntry("public:block","thinking",125,kind="progress",jobId="j",state="running")
        val final=MessageEntry("job:j","answer",126,kind="reply",jobId="j",state="done")
        val rows=appendWindow(appendWindow(initial,listOf(live)),listOf(initial.last(),final))
        assertEquals(122,rows.size)
        val chat=conversationEntries(rows)
        assertEquals(121,chat.size)
        assertEquals(final,chat.last())
        assertSame(rows,appendWindow(rows,emptyList()))
    }

    @Test fun sparseReplyDoesNotTurnTruncatedOutputIntoFull() {
        val job=json("id" to "foo","status" to "done","reply" to "first paragraph","full" to false)
        val result=json("jobs" to JSONArray().put(job))
        assertFalse(detailEntries(result).single().full)
        job.put("full",true)
        assertTrue(detailEntries(result).single().full)
    }

    @Test fun fullJobWatermarkSurvivesAnEmptyDeltaButCannotHideANewerTerminal() {
        val time="2026-11-02T00:00:00Z"
        val worker=json("id" to "w","status" to "idle","lastInteractionAt" to time)
        val j=json("id" to "j","worker" to "w","status" to "running","createdAt" to time,"updatedAt" to time)
        val device=HubDevice("pc","fixture",true,"owner",json("workers" to JSONArray().put(worker),"jobs" to JSONArray().put(j)))
        val view=json("worker" to worker,"jobs" to JSONArray(),"jobRevisions" to JSONArray().put(JSONObject(j.toString())))
        assertFalse(detailBehindSnapshot(view,device,"w"))
        j.put("status","done")
        assertTrue(detailBehindSnapshot(view,device,"w"))
    }

    @Test fun readReceiptsSerializeConflateAndNeverHoldAnotherWorker()=runBlocking {
        val lane=ReadLane(this)
        val first=CompletableDeferred<Unit>()
        val gate=CompletableDeferred<Unit>()
        val finished=CompletableDeferred<Unit>()
        val calls=mutableListOf<Int>()
        lane.offer("a"){calls.add(1);first.complete(Unit);gate.await()}
        withTimeout(2000){first.await()}
        lane.offer("a"){calls.add(2)}
        lane.offer("a"){calls.add(3);finished.complete(Unit)}
        val other=CompletableDeferred<Unit>()
        lane.offer("b"){calls.add(4);other.complete(Unit)}
        withTimeout(2000){other.await()}
        assertEquals(listOf(1,4),calls)
        gate.complete(Unit)
        withTimeout(2000){finished.await()}
        assertEquals(listOf(1,4,3),calls)
    }
}
