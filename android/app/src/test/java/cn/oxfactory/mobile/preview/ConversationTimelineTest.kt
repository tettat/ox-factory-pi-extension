package cn.oxfactory.mobile.preview

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ConversationTimelineTest {
    private fun block(n:Int,text:String,time:Long=n.toLong()+1,type:String="text",target:String="")=json("id" to "j:$n","text" to text,"type" to type,"time" to time,"queuedJobId" to target)
    private fun snapshot(state:String="running",reply:String="",vararg blocks:JSONObject)=json("jobs" to JSONArray(listOf(json("id" to "j","createdAt" to "2026-11-01T00:00:00Z","finishedAt" to if(state=="completed")"2026-11-01T01:00:00Z" else "","status" to state,"reply" to reply,"publicConversation" to JSONArray(blocks.toList())))))
    private fun merge(old:List<MessageEntry>,next:List<MessageEntry>):List<MessageEntry> = old.associateBy {it.id}.toMutableMap().apply {next.forEach {put(it.id,mergeEntry(get(it.id),it))}}.values.toList()

    @Test fun noOutputMeansNoAssistantQueueOrThinkingPlaceholder() {
        for(state in listOf("queued","running","thinking","completed")) {
            val rows=detailEntries(snapshot(state))
            assertTrue("State barrier is still persisted",rows.isNotEmpty())
            assertTrue(conversationEntries(rows).isEmpty())
        }
        assertEquals("",messageStatusLabel("queued"));assertEquals("",messageStatusLabel("pending",true))
        assertEquals("真实过程",conversationEntries(detailEntries(snapshot("queued","",block(0,"真实过程")))).single().text)
    }
    @Test fun independentBlocksStayInOrderAroundSteerAndUpdateByStableId() {
        val question=MessageEntry("request:steer","更改要求",2,human=true,kind="request",jobId="queued")
        val old=detailEntries(snapshot("running","",block(0,"之前",1),block(1,"更改要求",2,"steer","queued")))+question
        val next=detailEntries(snapshot("running","",block(2,"之后",3)),preview=true)
        val rows=merge(old,next)
        assertEquals(listOf("之前","更改要求","之后"),conversationEntries(rows).map {it.text})
        val updated=merge(rows,detailEntries(snapshot("running","",block(2,"之后继续输出",3)),preview=true))
        assertEquals(listOf("之前","更改要求","之后继续输出"),conversationEntries(updated).map {it.text})
        assertEquals(updated.map {it.id}.toSet().size,updated.size)
        assertEquals("之后继续输出",merge(updated,next).first {it.id=="public:j:2"}.text)
    }
    @Test fun completeAnswerUsesCompletionTimeAndReplacesProcessOnlyInPresentation() {
        val q=MessageEntry("request:original","原提问",millis("2026-11-01T00:00:00Z"),true,"request",jobId="j")
        val steer=q.copy(id="request:steer",text="中途插话",time=millis("2026-11-01T00:30:00Z"),jobId="s")
        val rows=merge(detailEntries(snapshot("running","",block(0,"过程"))),detailEntries(snapshot("completed","最终回答")))+q+steer
        val shown=conversationEntries(rows)
        assertEquals(listOf("原提问","中途插话","最终回答"),shown.map {it.text})
        assertEquals(millis("2026-11-01T01:00:00Z"),shown.last().time)
        assertTrue("Retain the real events in cache",rows.any {it.kind=="progress" && it.text=="过程"})
        val late=merge(rows,detailEntries(snapshot("running","",block(0,"迟到内容"),block(4,"迟到新块"))))
        assertEquals(shown,conversationEntries(late))
    }
    @Test fun emptyTerminalRetainsSeparateProcessWithoutInventingFinalAnswer() {
        val rows=merge(detailEntries(snapshot("running","",block(0,"过程一"),block(2,"过程二"))),detailEntries(snapshot("completed")))
        val shown=conversationEntries(rows)
        assertEquals(listOf("过程一","过程二"),shown.map {it.text})
        assertTrue(shown.all {it.progressOnly && messageStatusLabel(it)=="已结束"})
    }
    @Test fun oldCombinedCacheDoesNotDuplicateIndependentPublicBlocks() {
        val old=MessageEntry("job:j","旧整段缓存",1,state="running",jobId="j",progressOnly=true)
        val rows=merge(listOf(old),detailEntries(snapshot("running","",block(0,"旧整段缓存"),block(2,"新消息")),preview=true))
        assertEquals(listOf("旧整段缓存","新消息"),conversationEntries(rows).map {it.text})
    }
    @Test fun sameTimestampUsesNumericBlockOrderAndSteerIdentitySurvivesStorage() {
        val rows=detailEntries(snapshot("running","",block(10,"第十",1),block(2,"第二",1),block(4,"插话",2,"steer","s")))
        assertEquals(listOf("第二","第十","插话"),conversationEntries(rows).map {it.text})
        val link=rows.first {it.kind=="steer"}
        assertEquals(link,MessageEntry.from(link.toJson()));assertEquals("s",link.relatedJobId)
    }
    @Test fun jobDetailAndFallbackUseServerTimeNotTheRequestStart() {
        val entry=MessageEntry("job:j","旧过程",1,state="running",jobId="j",progressOnly=true)
        val result=json("job" to json("id" to "j","status" to "completed","createdAt" to "2026-11-01T00:00:00Z","updatedAt" to "2026-11-01T02:00:00Z"),"reply" to "最终答复")
        assertEquals(millis("2026-11-01T02:00:00Z"),fullReplyEntry(entry,result).time)
        result.obj("job").put("finishedAt","2026-11-01T01:00:00Z")
        assertEquals(millis("2026-11-01T01:00:00Z"),fullReplyEntry(entry,result).time)
    }
    @Test fun unsupportedPrivateEventsAndBlankBlocksNeverAppear() {
        val rows=detailEntries(snapshot("running","",block(0,"工具内部",1,"tool"),block(1,"私有推理",2,"thinking"),block(2,""),block(3,"公开答复")))
        assertEquals(listOf("公开答复"),conversationEntries(rows).map {it.text})
        assertTrue(conversationEntries(detailEntries(snapshot("running","",block(0,"工具内部",1,"tool"),block(1,"私有推理",2,"thinking")))).isEmpty())
    }
}
