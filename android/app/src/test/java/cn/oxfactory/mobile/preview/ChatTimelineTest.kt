package cn.oxfactory.mobile.preview

import org.junit.Assert.*
import org.junit.Test

class ChatTimelineTest {
    private fun delivery(time:Long,hidden:Boolean=false)=Delivery("old_request","account","factory","worker","{\"body\":{\"message\":\"old\"}}","uncertain","old error",time,hidden=hidden)
    @Test fun oldFailedMessageDoesNotStickBelowNewReplies() {
        val messages=listOf(MessageEntry("new_reply","new",300,false),MessageEntry("user_new","newer",200,true))
        assertEquals(listOf("new_reply","user_new","delivery:old_request"),chatTimeline(messages,listOf(delivery(100))).map {it.id})
    }
    @Test fun localRemovalHidesWithoutDestroyingOriginalIdAndPayload() {
        val old=delivery(100,true);assertTrue(chatTimeline(emptyList(),listOf(old)).isEmpty());assertEquals("old",old.text);assertEquals("old_request",old.id)
    }
    @Test fun pendingUsesOriginalCreatedTimeAndStableId() {
        val d=delivery(200).copy(phase="submitting");val row=chatTimeline(listOf(MessageEntry("reply","r",100,false)),listOf(d)).first()
        assertEquals("delivery:old_request",row.id);assertEquals(200,row.time);assertTrue(row.delivery!!.pending)
    }
    @Test fun identicalTimestampsRetainExistingQuestionProgressAndFinalOrder() {
        val entries=listOf(MessageEntry("request:z","question",200,true,kind="request"),
            MessageEntry("live:10","later segment",200,kind="progress"),MessageEntry("live:2","earlier segment",200,kind="progress"),
            MessageEntry("answer:a","answer",200,kind="reply"))
        assertEquals(conversationEntries(entries).reversed().map {it.id},chatTimeline(entries,emptyList()).map {it.id})
        assertEquals("answer:a",chatTimeline(entries,emptyList()).first().id)
    }
    @Test fun pendingQuestionAtTheSameTimeStaysBeforeTheAnswerVisually() {
        val rows=chatTimeline(listOf(MessageEntry("answer","answer",200,kind="reply")),listOf(delivery(200)))
        assertEquals(listOf("answer","delivery:old_request"),rows.map {it.id})
    }
}
