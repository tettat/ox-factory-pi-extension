package cn.oxfactory.mobile.preview

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DesktopApprovalTest {
    private fun deviceWithApprovals(role: String, online: Boolean, approvals: JSONArray): HubDevice {
        val snap = JSONObject().put("desktopApprovals", approvals)
        return HubDevice("dev1", "我的电脑", online, role, snap)
    }

    @Test
    fun parsesActiveOwnerApprovalAndFiltersExpiredOrDismissed() {
        val now = 1_800_000_000_000L
        val arr = JSONArray()
            .put(JSONObject()
                .put("requestId", "req-expired-001")
                .put("name", "links.open")
                .put("label", "已过期")
                .put("detail", "http://127.0.0.1:4180/")
                .put("capabilities", JSONArray(listOf("仅此次打开")))
                .put("createdAt", now - 100_000L)
                .put("expiresAt", now - 1_000L))
            .put(JSONObject()
                .put("requestId", "req-active-002")
                .put("name", "links.open")
                .put("label", "允许打开本机或局域网页面？")
                .put("detail", "http://127.0.0.1:4180/")
                .put("capabilities", JSONArray(listOf("仅此次打开")))
                .put("createdAt", now - 5_000L)
                .put("expiresAt", now + 85_000L))

        val ownerState = HubUiState(
            authenticated = true,
            devices = listOf(deviceWithApprovals("owner", true, arr)),
            selected = "dev1"
        )
        val active = ownerState.activeApproval(now)
        assertEquals("req-active-002", active?.requestId)
        assertEquals("http://127.0.0.1:4180/", active?.detail)
        assertEquals(listOf("仅此次打开"), active?.capabilities)

        // Dismissed approval is suppressed locally immediately
        assertNull(ownerState.copy(dismissedApprovals = setOf("req-active-002")).activeApproval(now))

        // Non-owner or offline device never shows approval dialog
        val viewerState = ownerState.copy(devices = listOf(deviceWithApprovals("viewer", true, arr)))
        assertNull(viewerState.activeApproval(now))
        val offlineState = ownerState.copy(devices = listOf(deviceWithApprovals("owner", false, arr)))
        assertNull(offlineState.activeApproval(now))
    }
}
