package cn.oxfactory.mobile.preview

import org.junit.Assert.*
import org.junit.Test
import org.json.JSONArray

class HubModelsTest {
    @Test fun imageCacheDoesNotAliasEmployeeOrSource() {
        val key=imageCacheKey("account","device","worker","image")
        assertEquals(64,key.length)
        assertNotEquals(key,imageCacheKey("other","device","worker","image"))
        assertNotEquals(key,imageCacheKey("account","other","worker","image"))
        assertNotEquals(key,imageCacheKey("account","device","other","image"))
        assertNotEquals(key,imageCacheKey("account","device","worker","other"))
    }
    @Test fun offlineDeviceChoiceDoesNotRequireAnEarlierManualSelection() {
        val devices=listOf(HubDevice("first","first",false,"owner",json()),HubDevice("second","second",false,"owner",json()))
        assertEquals("first",selectedCachedDevice(devices,""))
        assertEquals("first",selectedCachedDevice(devices,"removed-device"))
        assertEquals("second",selectedCachedDevice(devices,"second"))
        assertEquals("",selectedCachedDevice(emptyList(),"removed-device"))
    }
    @Test fun httpsOriginsOnly() {
        assertEquals("https://example.com",normalizeHub(" HTTPS://Example.com:443/ "))
        assertEquals("https://192.168.1.10:8443",normalizeHub("https://192.168.1.10:8443"))
        listOf("http://example.com","https://a:b@example.com","https://example.com/a","https://example.com?token=a","https://example.com#x","https://example.com:0","https://example.com:65536","javascript:alert(1)").forEach { value -> assertTrue(value,runCatching {normalizeHub(value)}.isFailure) }
    }
    @Test fun onlyTheExplicitHomeLanHostAllowsHttp() {
        assertEquals(HOME_LAN_HTTP_ORIGIN,normalizeHub(HOME_LAN_HTTP_ORIGIN+"/"))
        assertEquals("http://192.168.50.10",normalizeHub("http://192.168.50.10:80"))
        listOf("http://192.168.31.237:8443","http://192.168.50.10.evil.example:8443","http://10.0.0.1","http://127.0.0.1:8443","http://localhost:8443","http://8.8.8.8","http://192.168.031.236:8443",HOME_LAN_HTTP_ORIGIN+"?secret=x","http://u:p@192.168.50.10:8443",HOME_LAN_HTTP_ORIGIN+"/api/me").forEach {assertTrue(it,runCatching {normalizeHub(it)}.isFailure)}
        assertNotEquals(accountScope(HOME_LAN_HTTP_ORIGIN,"owner"),accountScope("https://192.168.50.10:8443","owner"))
    }
    @Test fun cacheNeverAliasesAccountDeviceOrWorker() {
        val a=accountScope("https://one.example","alice")
        val b=accountScope("https://one.example","bob")
        val c=accountScope("https://two.example","alice")
        assertEquals(3,setOf(a,b,c).size)
        assertEquals(5,setOf(conversationScope(a,"pc","牛来"),conversationScope(b,"pc","牛来"),conversationScope(c,"pc","牛来"),conversationScope(a,"pc2","牛来"),conversationScope(a,"pc","豹拉")).size)
    }
    @Test fun hierarchyDoesNotDestroyRawUnread() {
        val w=HubWorker.from(json("id" to "assistant","manager" to "lead","unreadCount" to 7))
        assertEquals("mute",w.effective);assertEquals(0,w.unread);assertEquals(7,w.rawUnread)
        assertEquals(7,HubWorker.from(json("id" to "assistant","manager" to "lead","attention" to "follow","unreadCount" to 7)).unread)
    }
    @Test fun finalReplyReplacesRunningPublicConversation() {
        val running=detailEntries(json("jobs" to JSONArray(listOf(json("id" to "j","status" to "running","publicConversation" to JSONArray(listOf(json("type" to "text","text" to "处理中")))))))).single()
        val done=detailEntries(json("jobs" to JSONArray(listOf(json("id" to "j","status" to "completed","reply" to "完成结果","publicConversation" to JSONArray(listOf(json("type" to "text","text" to "旧实时信息")))))))).single()
        assertEquals(running.id,done.id);assertEquals("完成结果",mergeEntry(running,done).text)
    }
    @Test fun olderSummaryNeverClobbersSavedFullReply() {
        val full=MessageEntry("job:1","完整长内容",1,full=true)
        assertEquals("完整长内容",mergeEntry(full,full.copy(text="摘要",full=false)).text)
    }
    @Test fun fallbackStatsUseRealSnapshotWithoutInventingTrend() {
        val device=HubDevice("pc","test",true,"owner",json("usageDate" to "2026-11-01","workers" to JSONArray(listOf(json("id" to "w","tokenToday" to json("input" to 100,"cachedInput" to 80,"output" to 20,"total" to 120))))))
        val usage=snapshotUsage(device)!!
        assertEquals(120,usage.obj("report").obj("totals").optInt("totalTokens"));assertEquals(80,usage.obj("report").obj("totals").optInt("cachedInputTokens"))
        assertEquals(0,usage.obj("trend").arr("days").length());assertEquals("directorySnapshot",usage.str("source"))
    }
    @Test fun staleRunningStateCannotReplaceTerminalResult() {
        val final=MessageEntry("job:1","最终结果",1,state="completed")
        assertEquals(final,mergeEntry(final,final.copy(text="旧过程",state="running")))
    }
    @Test fun requestAndTaskCopiesDeduplicateByServerIdentity() {
        val request=json("id" to "r1","message" to "测试")
        assertEquals(1,detailEntries(json("requests" to JSONArray(listOf(request)),"talkRequests" to JSONArray(listOf(request)))).size)
    }
    @Test fun linksCannotInvokeLocalOrJavascriptSchemes() {
        assertTrue(safeWebLink("https://example.com/doc#section"))
        listOf("javascript:alert(1)","intent://foo","file:///sdcard/a","content://secrets","https://u:p@example.com").forEach {assertFalse(safeWebLink(it))}
    }
    @Test fun mathPreservesCodeAndCurrency() {
        val root=parseMathMarkdown("公式 \$x^2\$、价格 \$12.50\$、`\$a\$`\n\n\\[x=1\\]")
        val inline=root.firstChild.firstChild.next as io.noties.markwon.ext.latex.JLatexMathNode
        assertEquals("x^2",inline.latex())
        assertEquals("、价格 \$12.50\$、",(inline.next as org.commonmark.node.Text).literal)
        assertEquals("\$a\$",(inline.next.next as org.commonmark.node.Code).literal)
        assertEquals("x=1",(root.lastChild as io.noties.markwon.ext.latex.JLatexMathBlock).latex())
    }
}
