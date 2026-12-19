package cn.oxfactory.mobile.preview

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AttentionEditTest {
    private val key = "pc" to "小牛"
    private val pending = AttentionEdit(saving = true, pendingMode = "follow")
    private fun device(ms: Int, id: String = "pc", mode: String = "auto"): HubDevice {
        val worker = json("id" to key.second, "manager" to "组长", "attention" to mode,
            "effectiveAttention" to if (mode == "auto") "mute" else mode, "unreadCount" to 7, "humanUnreadCount" to 0)
        return HubDevice(id, "电脑", true, "owner", json("workers" to JSONArray(listOf(worker)),
            "observedAt" to "2026-12-19T07:22:46.${ms}Z"))
    }
    private val ui = HubUiState(account = "one", selected = key.first, devices = listOf(device(150)),
        attentionEdits = mapOf(key to pending))
    private fun response(worker: String = key.second) = json("observedAt" to "2026-12-19T07:22:46.258Z",
        "worker" to json("worker" to worker, "attention" to "follow", "effectiveAttention" to "follow", "manager" to "组长"))
    private val ack = AttentionReceipt.parse(response(), key.second, "attention", "follow")

    @Test fun delayedSnapshotDoesNotUndoSavedChoiceOrLeakToOtherDevices() {
        val saved = ui.finishAttention(key, pending, ack, "")
        assertEquals("auto", ui.workers.single().attention)
        assertEquals(7, saved.workers.single().unread)
        assertEquals("已保存", saved.attentionEdits[key]?.feedback)
        assertFalse(saved.attentionEdits.getValue(key).saving)
        val lagged = saved.withDevices(listOf(device(257), device(100, "other")), 9)
        assertEquals("follow", lagged.workers.single().attention)
        assertEquals("组长", lagged.workers.single().manager)
        assertEquals("auto", lagged.devices.last().workers.single().attention)
        val changed = lagged.withDevices(listOf(device(500, mode = "collapse")), 10)
        assertEquals("collapse", changed.workers.single().effective)
        assertEquals(0, changed.workers.single().unread)
        assertNull(changed.attentionEdits[key]?.confirmed)
    }

    @Test fun changedOnPcBeforeSlowAcknowledgement() {
        val newer = ui.withDevices(listOf(device(900, mode = "mute")), 11)
        assertEquals("mute", newer.finishAttention(key, pending, ack, "").workers.single().attention)
        assertSame(ui, ui.finishAttention(key, pending.copy(), ack, ""))
        assertSame(ui, ui.finishAttention("other" to key.second, pending, ack, ""))
    }

    @Test fun failuresRestoreSelectionAndRejectUnexpectedReceipts() {
        val failed = ui.finishAttention(key, pending, null, "保存未确认")
        assertFalse(failed.attentionEdits.getValue(key).saving)
        assertTrue(failed.attentionEdits.getValue(key).failed)
        assertNull(failed.attentionEdits[key]?.pendingMode)
        assertEquals("auto", failed.workers.single().attention)
        for (bad in listOf(response("其他"), response().put("observedAt", "bad"),
            response().apply { obj("worker").put("effectiveAttention", "mute") })) {
            assertTrue(runCatching { AttentionReceipt.parse(bad, key.second, "attention", "follow") }.isFailure)
        }
        assertTrue(runCatching { AttentionReceipt.parse(response(), key.second, "attention", "collapse") }.isFailure)
    }

    @Test fun oldReadMarkOnlyChangesCounts() {
        val row = ui.finishAttention(key, pending, ack, "").device!!.snapshot.arr("workers").getJSONObject(0)
        applyReadCounts(row, json("id" to "someone", "manager" to null, "attention" to "auto",
            "effectiveAttention" to "mute", "unreadCount" to 3, "humanUnreadCount" to 0))
        val worker = HubWorker.from(row)
        assertEquals(key.second, worker.id)
        assertEquals("组长", worker.manager)
        assertEquals("follow", worker.attention)
        assertEquals(3, worker.unread)
    }

    @Test fun nullableManagerHonorsDefaultAndRapidSecondEditRemainsPending() {
        val saved = ui.finishAttention(key, pending, ack, "")
        val next = AttentionEdit(saving = true, confirmed = ack)
        val editing = saved.copy(attentionEdits = mapOf(key to next)).withDevices(listOf(device(450, mode="follow")), 11)
        val result = response().put("observedAt", "2026-12-19T07:22:46.500Z")
        result.obj("worker").put("manager", JSONObject.NULL).put("attention", "auto")
        val updated = editing.finishAttention(key, next, AttentionReceipt.parse(result, key.second, "manager", null), "")
        assertNull(updated.workers.single().manager)
        assertEquals("auto", updated.workers.single().attention)
        assertEquals("follow", updated.workers.single().effective)
        assertFalse(updated.attentionEdits.getValue(key).saving)
    }
}