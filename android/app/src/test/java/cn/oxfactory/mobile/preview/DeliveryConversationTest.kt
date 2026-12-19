package cn.oxfactory.mobile.preview

import org.junit.Assert.*
import org.junit.Test

class DeliveryConversationTest {
    private fun delivery(job:String="j")=Delivery("op","a","pc","w",json("body" to json("message" to "我的问题","mode" to "steer")).toString(),"delivered","",1,
        result=json("request" to json("id" to "r","jobId" to job)).toString())
    @Test fun onlyThisRequestAndItsAnswerAreShownNotTheWholeChat() {
        val question=MessageEntry("request:r","我的问题",1,true,"request",jobId="j")
        val answer=MessageEntry("job:j","对应答案",3,state="completed",jobId="j")
        val other=MessageEntry("job:new","不相关的新答案",4,state="completed",jobId="other")
        val result=deliveryConversation(delivery(),listOf(question,answer,other))
        assertEquals(question,result.question);assertEquals(listOf(answer),result.answers);assertEquals("j",result.replyJobId)
    }
    @Test fun cachedRequestSuppliesJobIdMissingFromImmediateDeliveryReceipt() {
        val question=MessageEntry("request:r","我的问题",1,true,"request",jobId="j")
        assertEquals("j",deliveryConversation(delivery(""),listOf(question)).replyJobId)
    }
    @Test fun steerUsesExplicitAssociationAndShowsCompleteAnswerNotGuessedSuffix() {
        val link=MessageEntry("public:active:1","我的问题",2,true,"steer",jobId="active",relatedJobId="j")
        val receipt=MessageEntry("job:j","steer_accepted",3,state="completed",jobId="j")
        val answer=MessageEntry("job:active","之前和插话之后的完整回复",4,state="completed",jobId="active")
        val result=deliveryConversation(delivery(),listOf(link,receipt,answer))
        assertEquals("active",result.replyJobId);assertEquals(listOf(answer),result.answers)
    }
    @Test fun missingOrAmbiguousSteerLinkNeverGuessesTheLatestJob() {
        val receipt=MessageEntry("job:j","Steer accepted for active turn 01a199a4-e122-7ce0-8a26-9387373f890e",3,state="completed",jobId="j")
        val other=MessageEntry("job:new","另一次对话的答案",4,state="completed",jobId="other")
        val r=deliveryConversation(delivery(),listOf(receipt,other))
        assertEquals("j",r.replyJobId);assertEquals("已送达",r.answers.single().text)
        val ambiguous=listOf("a","b").map {MessageEntry("public:$it:0","相同问题",2,true,"steer",jobId=it,relatedJobId="j")}
        assertEquals("j",deliveryConversation(delivery(),ambiguous+receipt+other).replyJobId)
    }
    @Test fun explicitSteerMetadataIsUsedButQueueIsNotGuessedByText() {
        val receipt=MessageEntry("job:j","steer_accepted",3,state="completed",jobId="j",relatedJobId="active")
        assertEquals("active",deliveryConversation(delivery(),listOf(receipt)).replyJobId)
        val unrelated=receipt.copy(jobId="unrelated",relatedJobId="elsewhere")
        assertEquals("j",deliveryConversation(delivery(),listOf(unrelated)).replyJobId)
    }
    @Test fun noOutputShowsOnlyTheQuestionAndKeepsOriginalTime() {
        val state=MessageEntry("job:j","",2,state="queued",jobId="j",progressOnly=true)
        val r=deliveryConversation(delivery(),listOf(state))
        assertEquals("我的问题",r.question.text);assertEquals(1L,r.question.time);assertTrue(r.answers.isEmpty())
    }
}
