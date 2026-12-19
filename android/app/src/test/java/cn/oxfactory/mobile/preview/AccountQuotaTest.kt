package cn.oxfactory.mobile.preview

import org.junit.Assert.*
import org.junit.Test
import org.json.*

class AccountQuotaTest {
    private val t=1796976000000L
    private fun report(state:String,value:Any?=33.0)=QuotaReport.parse(json("schema" to 1,"checkedAt" to t,"accounts" to JSONArray(listOf(
        json("provider" to "codex","state" to state,"checkedAt" to t,"email" to "private@dummy.example","windows" to JSONArray(listOf(
            json("kind" to "week","group" to "do-not-cache-secret","remainingPercent" to value,"resetAt" to t+60_000))))))))
    @Test fun missingIsNotZeroAndRealZeroIsPreserved(){
        assertEquals("unavailable",report("available",null).rows.first().state)
        assertEquals("暂不可查",quotaPercent(null));assertEquals("0%",quotaPercent(0.0));assertEquals("<0.1%",quotaPercent(0.003))
        assertEquals("available",report("available",0).rows.first().state)
        assertEquals("unavailable",report("available","0").rows.first().state)
        assertFalse(report("available").serialize().contains("private@"));assertFalse(report("available").serialize().contains("do-not-cache"))
    }
    @Test fun transientHistoryAndLogoutAreDistinct(){
        val last=report("available")
        val failed=report("unavailable").withHistory(last)
        assertEquals("unavailable",failed.rows.first().state);assertEquals(t,failed.rows.first().observed)
        assertEquals(failed,QuotaReport.parse(JSONObject(failed.serialize()),stored=true))
        assertTrue(report("login").withHistory(last).rows.first().windows.isEmpty())
        assertTrue(report("denied").withHistory(last).rows.first().windows.isEmpty())
        assertTrue(report("unconfigured").withHistory(last).rows.first().windows.isEmpty())
        assertEquals(1,failed.rows.count{it.provider=="codex"})
    }
    @Test fun beijingRegardlessOfPhoneZoneAndHonestReset(){
        assertEquals("01-01 08:00",quotaTime(Instant2025));assertEquals("未提供重置时间",quotaCountdown(null,t))
        assertEquals("已到重置时间，待刷新",quotaCountdown(t,t))
        assertEquals("距重置 1天 2小时",quotaCountdown(t+26*3600000,t));assertEquals("距重置 1分",quotaCountdown(t+30,t))
    }
    @Test fun oldHubsAndOldConnectorsDoNotQueryAndCachesAreIsolated(){
        fun device(advertises:Boolean,broker:Boolean):HubDevice{
            val v=json("id" to "device-fixture","role" to "viewer","accountQuota" to broker,"snapshot" to json("capabilities" to JSONArray(if(advertises)listOf("account-quota-v1")else emptyList<String>())))
            return HubDevice.from(v)
        }
        assertFalse(device(false,true).accountQuota);assertFalse(device(true,false).accountQuota);assertTrue(device(true,true).accountQuota)
        assertNotEquals(quotaKey("A","desktop1"),quotaKey("A","desktop2"));assertNotEquals(quotaKey("A","pc"),quotaKey("B","pc"))
        assertTrue(quotaFresh(t,t+260_000));assertFalse(quotaFresh(t,t+31_000,true));assertFalse(quotaFresh(t,t-1000))
    }
    private val Instant2025=1735689600000L
}
