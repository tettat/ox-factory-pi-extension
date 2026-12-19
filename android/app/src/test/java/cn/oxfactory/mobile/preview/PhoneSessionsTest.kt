package cn.oxfactory.mobile.preview

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PhoneSessionsTest{
    @Test fun needsHubAndDeviceCapabilityAndOwner(){
        val s=json("capabilities" to org.json.JSONArray(listOf("desktop-sessions-v1")))
        fun parse(role:String,hub:Boolean,snap:JSONObject)=HubDevice.from(json("id" to "one","role" to role,"snapshot" to snap,"desktopSessions" to hub)).desktopSessions
        assertFalse(parse("owner",false,s));assertFalse(parse("owner",true,JSONObject()));assertFalse(parse("viewer",true,s));assertTrue(parse("owner",true,s))
    }
    @Test fun cachesAndRetryKeysCannotCrossAccountsFactoriesOrUserIntent(){
        val a=SessionTarget("a","pc","token");val b=a.copy(device="other");val c=a.copy(account="b")
        assertNotEquals(a.pageKey("list",JSONObject()),b.pageKey("list",JSONObject()))
        assertNotEquals(a.pageKey("get",json("id" to "x")),c.pageKey("get",json("id" to "x")))
        assertNull(a.pageKey("get",json("id" to "x","beforeSeq" to 2)))
        assertEquals(a.intentKey("send",json("id" to "a","text" to "问")),a.intentKey("send",json("text" to "问","id" to "a")))
        assertNotEquals(a.intentKey("send",json("id" to "a","text" to "问")),a.intentKey("send",json("id" to "b","text" to "问")))
        assertFalse(a.intentKey("send",json("text" to "私人正文")).contains("私人正文"))
    }

    @Test fun workerBranchOrdinaryBranchAndBlankSessionAreDifferentRequests() = kotlinx.coroutines.runBlocking {
        val calls = mutableListOf<Pair<String, JSONObject>>()
        val api = PhoneSessions({ method, body ->
            calls += method to body
            json("session" to json("id" to "new-" + calls.size))
        }, { _, _ -> null })
        assertEquals("new-1", api.branchFromWorker("小牛"))
        assertEquals("new-2", api.create("  ", ""))
        assertEquals("new-3", api.branchFromSession("new-2"))
        assertEquals("new-4", api.create("  标题  ", "agy"))
        assertEquals(listOf("branch", "create", "branch", "create"), calls.map { it.first })
        assertEquals(setOf("worker"), calls[0].second.keySet())
        assertEquals("小牛", calls[0].second.str("worker"))
        assertEquals(0, calls[1].second.length())
        assertEquals(setOf("id"), calls[2].second.keySet())
        assertEquals("new-2", calls[2].second.str("id"))
        assertEquals("标题", calls[3].second.str("title"))
        assertEquals("agy", calls[3].second.str("providerId"))
    }

    @Test fun branchCannotReopenSource() = kotlinx.coroutines.runBlocking {
        val api = PhoneSessions({ _, _ -> json("session" to json("id" to "original")) }, { _, _ -> null })
        assertTrue(runCatching { api.branchFromSession("original") }.isFailure)
    }

    @Test fun sessionsDoNotReplaceDiagnosticsOrQuota() {
        val caps = org.json.JSONArray(listOf("account-quota-v1", "desktop-sessions-v1"))
        val device = HubDevice.from(json("role" to "owner", "online" to true, "id" to "pc",
            "snapshot" to json("capabilities" to caps), "accountQuota" to true,
            "desktopSessions" to true, "mobileDiagnostics" to true))
        assertTrue(device.desktopSessions && device.accountQuota && device.mobileDiagnostics)
        val s = HubUiState(authenticated = true, selected = device.id, devices = listOf(device))
        assertEquals("", sessionAccess(s))
        assertTrue(sessionAccess(s.copy(loginRequired = true)).isNotEmpty())
        assertTrue(sessionAccess(s.copy(devices = listOf(device.copy(online = false)))).isNotEmpty())
        assertTrue(sessionAccess(s.copy(devices = listOf(device.copy(role = "operator")))).isNotEmpty())
    }
}
