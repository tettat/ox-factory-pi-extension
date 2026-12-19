package cn.oxfactory.mobile.preview

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class TerminalReplyPolicyTest {
    private fun detail(state:String,reply:String="",live:String="",attachments:JSONArray=JSONArray())=json("jobs" to JSONArray(listOf(
        json("id" to "j","status" to state,"reply" to reply,"attachments" to attachments,
            "publicConversation" to JSONArray(if(live.isBlank())emptyList() else listOf(json("type" to "text","text" to live)))))))
    private fun apply(previous:List<MessageEntry>,next:JSONObject):List<MessageEntry> {
        val cache=previous.associateBy {it.id}.toMutableMap()
        detailEntries(next,preview=true).forEach {cache[it.id]=mergeEntry(cache[it.id],it)}
        return cache.values.toList()
    }
    @Test fun completionWithoutBodyClosesPersistedStreamWithoutLosingItsText() {
        val stream=detailEntries(detail("running",live="已展示的过程"))
        val merged=apply(stream,detail("completed")).single()
        assertEquals("completed",merged.state);assertEquals("已展示的过程",merged.text)
        assertFalse(executionIsActive(merged.state))
        assertTrue(merged.progressOnly);assertEquals("已结束",messageStatusLabel(merged))
    }
    @Test fun failureWithoutBodyClosesPersistedStream() {
        val merged=apply(detailEntries(detail("running",live="部分进度")),detail("failed")).single()
        assertEquals("failed",merged.state);assertEquals("部分进度",merged.text)
        assertTrue(merged.progressOnly);assertEquals("执行失败",messageStatusLabel(merged))
    }
    @Test fun completedPublicConversationIsStillReadableWhenNoFinalAnswerExists() {
        val entry=detailEntries(detail("completed",live="最后一段公开过程")).single()
        assertEquals("最后一段公开过程",entry.text);assertEquals("completed",entry.state)
    }
    @Test fun attachmentOnlyResultIsNotDropped() {
        val files=JSONArray(listOf(json("id" to "image-one","mimeType" to "image/png","name" to "结果.png")))
        val entry=detailEntries(detail("completed",attachments=files)).single()
        assertEquals(1,conversationEntries(listOf(entry)).size);assertEquals(files.toString(),entry.attachments)
    }
    @Test fun blankTerminalMarkerIsHiddenButPreventsOldStreamResurrection() {
        val ended=detailEntries(detail("completed")).single()
        assertTrue(conversationEntries(listOf(ended)).isEmpty())
        val late=detailEntries(detail("running",live="迟到的旧过程")).single()
        assertFalse(executionIsActive(mergeEntry(ended,late).state))
    }
    @Test fun laterRealAnswerReplacesTheEndedProcess() {
        val ended=apply(detailEntries(detail("running",live="过程")),detail("completed"))
        val answer=apply(ended,detail("completed",reply="真实最终答复")).single()
        assertEquals("真实最终答复",answer.text);assertEquals("completed",answer.state)
        assertFalse(answer.progressOnly);assertEquals("完成",messageStatusLabel(answer))
    }
    @Test fun knownFinalAnswerSurvivesLaterEmptyOrProcessOnlyProjection() {
        val final=detailEntries(detail("completed",reply="已保存的完整答复"))
        assertEquals("已保存的完整答复",apply(final,detail("completed")).single().text)
        assertEquals("已保存的完整答复",apply(final,detail("completed",live="旧过程尾部")).single().text)
    }
    @Test fun legacyLiveJsonAndNewProcessFlagSurviveCacheRoundTrip() {
        val legacy=json("id" to "job:j","kind" to "reply","state" to "running","text" to "旧缓存过程")
        assertTrue(MessageEntry.from(legacy).progressOnly)
        val entry=MessageEntry.from(legacy).copy(state="completed")
        assertEquals(entry,MessageEntry.from(entry.toJson()));assertEquals("已结束",messageStatusLabel(entry))
        assertFalse(MessageEntry.from(legacy.put("progressOnly",false)).progressOnly)
        assertFalse(MessageEntry.from(json("kind" to "mail","state" to "running")).progressOnly)
    }
    @Test fun completedTailPreservesPreviouslyLoadedFullProcess() {
        val stream=detailEntries(detail("running",live="完整的公开过程\n第二段")).single()
        val tail=detailEntries(detail("completed",live="第二段"),preview=true).single()
        val ended=mergeEntry(stream,tail)
        assertEquals(stream.text,ended.text);assertTrue(ended.full);assertTrue(ended.progressOnly)
        assertEquals("已结束",messageStatusLabel(ended))
    }
    @Test fun realSummaryReplacesEvenFullEndedProcess() {
        val ended=apply(detailEntries(detail("running",live="很长的过程")),detail("completed")).single()
        val summary=MessageEntry("job:j","真实结果摘要",0,state="completed",full=false)
        assertEquals(summary,mergeEntry(ended,summary))
    }
    @Test fun emptyFullReplyCannotEraseKnownAnswerOrState() {
        val original=detailEntries(detail("completed",reply="已保存的回复")).single().copy(full=false)
        val empty=fullReplyEntry(original,json())
        assertEquals("completed",empty.state);assertEquals(original,mergeEntry(original,empty))
        val withImage=original.copy(attachments="[{\"id\":\"image\"}]")
        assertEquals(withImage,mergeEntry(withImage,fullReplyEntry(withImage,json())))
    }
    @Test fun fullReplyClosesProcessThenRealAnswerCanReplaceIt() {
        val stream=detailEntries(detail("running",live="部分进度")).single()
        val ended=mergeEntry(stream,fullReplyEntry(stream,json("job" to json("status" to "completed"))))
        assertEquals("已结束",messageStatusLabel(ended));assertEquals(stream.text,ended.text)
        val answer=mergeEntry(ended,fullReplyEntry(ended,json("reply" to "真实答复")))
        assertEquals("真实答复",answer.text);assertEquals("完成",messageStatusLabel(answer));assertTrue(answer.full)
    }
    @Test fun cancelledProcessHasNoSuccessfulCompletionLabel() {
        val cancelled=apply(detailEntries(detail("running",live="部分进度")),detail("cancelled")).single()
        assertEquals("已取消",messageStatusLabel(cancelled));assertTrue(cancelled.progressOnly)
    }
}
