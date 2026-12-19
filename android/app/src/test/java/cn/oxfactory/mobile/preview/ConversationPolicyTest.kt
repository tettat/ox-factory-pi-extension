package cn.oxfactory.mobile.preview

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class ConversationPolicyTest {
    @Test fun workerPreviewDoesNotExposeInternalSteerReceipt() {
        assertEquals("插话已送达",conversationPreview("Steer accepted for active turn 01a197b0-1234-5678-9abc-0123456789ab"))
        assertEquals("插话已送达",conversationPreview("steer_accepted"))
        assertEquals("Explain what Steer accepted means",conversationPreview("Explain what Steer accepted means"))
        assertEquals("Steer accepted for active turn is backend copy",conversationPreview("Steer accepted for active turn is backend copy"))
        assertEquals("Steer accepted for active turn documentation",conversationPreview("Steer accepted for active turn documentation"))
    }
    @Test fun actualConversationAndCachedReceiptAreChineseWithoutClaimingExecutionFinished() {
        val text="Steer accepted for active turn 01a199a4-e122-7ce0-8a26-9387373f890e"
        val original=MessageEntry("job:steer",text,1,state="completed",jobId="steer",full=false)
        val cached=MessageEntry.from(original.toJson())
        val shown=conversationEntries(listOf(cached)).single()
        assertEquals("已送达",shown.text);assertEquals("receipt",shown.kind)
        assertEquals("",messageStatusLabel(shown));assertTrue(shown.full)
        assertEquals(original.state,shown.state);assertEquals(original.jobId,shown.jobId)
        assertEquals(text,cached.text);assertEquals("reply",cached.kind)
    }
    @Test fun transportCopyNeverRewritesUserQuotesMailCodeOrNormalEnglish() {
        val text="Steer accepted for active turn 01a199a4-e122-7ce0-8a26-9387373f890e"
        val user=MessageEntry("request:quoted",text,1,human=true,kind="request")
        val code=MessageEntry("job:code","```text\n$text\n```",2,state="completed")
        val prose=MessageEntry("job:prose","$text\nThis is an example, not a receipt.",3,state="completed")
        val mail=MessageEntry("mail:quoted",text,4,kind="mail",sender="同事",recipient="元太")
        assertEquals(listOf(user,code,prose),conversationEntries(listOf(user,code,prose,mail)))
        assertEquals(mail,mailboxEntries(listOf(mail),"元太","元太","received").single())
    }
    @Test fun eventualAnswerStillReplacesTheRawReceiptAndShowsItsTrueStatus() {
        val receipt=MessageEntry("job:steer","steer_accepted",1,state="completed")
        val answer=receipt.copy(text="已修复输入框，验收通过。")
        val shown=conversationEntries(listOf(mergeEntry(receipt,answer))).single()
        assertEquals(answer,shown);assertEquals("完成",messageStatusLabel(shown))
    }
    private val incoming=MessageEntry("mail:1","收到的信",10,kind="mail",sender="同事",recipient="元太")
    private val outgoing=MessageEntry("mail:2","发出的信",11,kind="mail",sender="元太",recipient="同事")

    @Test fun inboxNeverLeaksIntoConversationEvenFromLegacyCache() {
        val legacy=MessageEntry.from(json("id" to "legacy","kind" to "mail","text" to "旧站内信","state" to "元太"))
        val reply=MessageEntry("job:1","回复",3)
        assertEquals(listOf(reply),conversationEntries(listOf(incoming,outgoing,legacy,reply)))
        assertTrue(mailIsSent(legacy,"元太"))
    }
    @Test fun mailFoldersAreDirectionalAndNewestFirst() {
        val all=listOf(incoming,outgoing,MessageEntry("job:1","回复",20))
        assertEquals(listOf(outgoing,incoming),mailboxEntries(all,"元太","元太","all"))
        assertEquals(listOf(incoming),mailboxEntries(all,"元太","元太","received"))
        assertEquals(listOf(outgoing),mailboxEntries(all,"元太","元太","sent"))
    }
    @Test fun mailKeepsEnvelopeInPersistentJson() {
        assertEquals(incoming,MessageEntry.from(incoming.toJson()))
        val value=detailEntries(json("messages" to JSONArray(listOf(json("id" to "1","from" to "牛来","to" to "元太","content" to "一封信"))))).single()
        assertEquals("牛来",value.sender);assertEquals("元太",value.recipient);assertTrue(conversationEntries(listOf(value)).isEmpty())
    }
    @Test fun quietRefreshNeverRequestsSpinnerOrAutoReadsPrefetch() {
        assertTrue(ConversationLoad.ENTER.visibleFeedback);assertTrue(ConversationLoad.MANUAL.visibleFeedback)
        assertFalse(ConversationLoad.POLL.visibleFeedback);assertFalse(ConversationLoad.AFTER_SEND.visibleFeedback)
        assertFalse(ConversationLoad.PREFETCH.visibleFeedback);assertFalse(ConversationLoad.PREFETCH.markRead)
        assertTrue(ConversationLoad.POLL.markRead)
    }
    @Test fun streamingUpdatesReuseOneMessageIdentity() {
        fun snapshot(vararg chunks:String)=json("jobs" to JSONArray(listOf(json("id" to "stream","status" to "running","publicConversation" to JSONArray(chunks.map {json("type" to "text","text" to it)})))))
        val first=detailEntries(snapshot("第一段")).single()
        val next=detailEntries(snapshot("第一段","下一段")).single()
        assertEquals(first.id,next.id);assertEquals("第一段\n\n下一段",mergeEntry(first,next).text)
    }
    @Test fun backgroundTailCannotErasePreviouslyLoadedStream() {
        val full=MessageEntry("job:1","完整过程甲\n\n完整过程乙",1,state="running",full=true)
        val tail=detailEntries(json("jobs" to JSONArray(listOf(json("id" to "1","status" to "running","publicConversation" to JSONArray(listOf(json("type" to "text","text" to "过程乙"))))))),preview=true).single()
        assertFalse(tail.full);assertEquals(full.text,mergeEntry(full,tail).text)
    }
    @Test fun terminalResultWinsAndHasConciseChineseState() {
        val done=MessageEntry("job:1","最终回复",1,state="reported")
        assertEquals(done,mergeEntry(done,done.copy(state="processing",text="旧过程")))
        assertEquals("完成",messageStatusLabel(done.state))
        assertEquals("正在思考",messageStatusLabel("running"))
    }
    @Test fun terminalSummaryNeverRelabelsOldThinkingTextAsFinal() {
        val running=MessageEntry("job:1","旧思考过程",1,state="running",full=true)
        val summary=running.copy(text="最终结果摘要",state="completed",full=false)
        assertEquals(summary,mergeEntry(running,summary))
    }
    @Test fun internalStateNamesAreNeverShownRaw() {
        listOf("steer_accepted","steer-accepted","steer accepted").forEach {assertEquals("插话已送达",messageStatusLabel(it,true))}
        assertEquals("",messageStatusLabel("INTERNAL_UNKNOWN"))
        assertEquals("",messageStatusLabel(""))
    }
    @Test fun newMessagesPreferSteerButExplicitQueueIsPreserved() {
        assertEquals("steer",DEFAULT_CHAT_MODE);assertEquals("steer",composeMode("auto"));assertEquals("steer",composeMode(""))
        assertEquals("queue",composeMode("queue"));assertEquals("steer",composeMode("steer"))
    }
    @Test fun queuedEmployeeIsStillWorking() {
        assertTrue(HubWorker.from(json("id" to "w","status" to "queued")).busy)
        assertFalse(HubWorker.from(json("id" to "w","status" to "idle")).busy)
    }
}
