package cn.oxfactory.mobile.preview

import org.junit.Assert.*
import org.junit.Test
import org.json.JSONObject

class SmartLinkTest {
    @Test fun interactiveSleepAndPressure() {
        assertTrue(smartTransport(CLOUD_LINK,false))
        assertFalse(smartTransport(HOME_LAN_HTTP_ORIGIN,false))
        assertFalse(smartTransport("https://example.invalid",true))
        assertEquals(LinkPhase.SLEEP,linkPhase(false,false,false,200000,180000))
        assertEquals(LinkPhase.LIVE,linkPhase(false,true,true,1000000,3000000))
        assertEquals(LinkPhase.IDLE,linkPhase(true,true,false,60000,0))
        assertEquals(LinkPhase.LIST,linkPhase(true,false,false,0,0))
        assertNull(previewInterval(LinkPhase.LIST,2))
        assertNull(previewInterval(LinkPhase.IDLE,0))
        assertEquals(60_000L,previewInterval(LinkPhase.LIST,1))
        assertEquals(watchdog(LinkPhase.LIVE,true,0,0),watchdog(LinkPhase.LIVE,true,2,0))
    }
    @Test fun routeAndVoteRequireExactScope() {
        assertNull(preferredLink(CLOUD_LINK,true,false,false))
        assertNull(preferredLink(CLOUD_LINK,false,true,false))
        assertEquals(CLOUD_LINK,preferredLink(HOME_LAN_HTTP_ORIGIN,true,false,false))
        assertEquals(HOME_LAN_HTTP_ORIGIN,preferredLink(CLOUD_LINK,true,true,false))
        val vote=json("resolved" to true,"requestId" to "one","allow" to true)
        assertTrue(approvalResult(vote,"one",true))
        assertTrue(runCatching{approvalResult(vote,"two",true)}.isFailure)
        assertTrue(runCatching{approvalResult(vote,"one",false)}.isFailure)
        vote.remove("resolved")
        assertTrue(runCatching{approvalResult(vote,"one",true)}.isFailure)
    }
    @Test fun forgetOldActivity() {
        val now=1000000000L
        assertEquals(listOf(now-100),recentVisits("1,999999900,1000000001",now))
        assertEquals(30000L,previewBoost(50))
    }
    @Test fun patchAndDiscardOptimisticChanges(){
        val f=StateFrames()
        val raw=JSONObject("""{"token":"t1","body":{"devices":[{"id":"a","snapshot":{"workers":[{"id":"A","unread":5},{"id":"B"}]}},{"id":"dropped"}]}}""")
        val first=f.apply(raw)
        first.arr("devices").getJSONObject(0).obj("snapshot").arr("workers").getJSONObject(0).put("unread",0)
        val q=JSONObject();f.attach(q);assertEquals("t1",q.str("base"))
        val patch=JSONObject("""{"base":"t1","token":"t2","body":{"devices":[{"id":"a","reuse":["workers"],"snapshot":{"workers":[null,{"id":"C"}]}}]}}""")
        val current=f.apply(patch)
        assertEquals(1,current.arr("devices").length())
        val w=current.arr("devices").getJSONObject(0).obj("snapshot").arr("workers")
        assertEquals(5,w.getJSONObject(0).optInt("unread"))
        assertEquals("C",w.getJSONObject(1).str("id"))
        try {f.apply(patch);fail()} catch(e:HubFailure){assertEquals("STATE_REBASE",e.code)}
        val clean=JSONObject();f.attach(clean);assertFalse(clean.has("base"))
    }
}
