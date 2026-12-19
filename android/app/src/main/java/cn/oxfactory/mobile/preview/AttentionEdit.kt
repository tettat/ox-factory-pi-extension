package cn.oxfactory.mobile.preview

import org.json.JSONObject

internal val attentionOptions = linkedMapOf("auto" to "按上下级默认", "follow" to "关注", "mute" to "静默", "collapse" to "折叠")

// Scoped by account (HubUiState), device and employee. Only a matching receipt can commit a change.
data class AttentionEdit(
    val saving: Boolean = false,
    val pendingMode: String? = null,
    val feedback: String = "",
    val failed: Boolean = false,
    val confirmed: AttentionReceipt? = null
)

data class AttentionReceipt(val at: Long, val manager: String?, val mode: String, val effective: String) {
    companion object {
        fun parse(result: JSONObject, worker: String, field: String, value: String?): AttentionReceipt {
            val patch = result.getJSONObject("worker")
            val mode = patch.str("attention")
            val manager = patch.str("manager").ifBlank { null }
            val effective = if (mode != "auto") mode else if (manager == null) "follow" else "mute"
            val at = millis(result.str("observedAt"))
            require(at > 0 && patch.str("worker") == worker && patch.has("manager") && mode in attentionOptions &&
                effective == patch.str("effectiveAttention") && when (field) {
                    "attention" -> mode == value
                    "manager" -> manager == value
                    else -> false
                })
            return AttentionReceipt(at, manager, mode, effective)
        }
    }

    fun applyTo(row: JSONObject) {
        row.put("manager", manager ?: JSONObject.NULL).put("attention", mode).put("effectiveAttention", effective)
        row.put("humanUnreadCount", if (effective == "follow") row.optInt("unreadCount") else 0)
    }
}

internal fun HubDevice.patchWorker(worker: String, apply: (JSONObject) -> Unit): HubDevice {
    val next = JSONObject(snapshot.toString())
    val row = next.arr("workers").objects().find { it.str("id") == worker } ?: return this
    apply(row)
    return copy(snapshot = next)
}

// A read receipt carries a full employee row from an earlier read. Never restore its policy.
internal fun applyReadCounts(row: JSONObject, patch: JSONObject) {
    for (field in listOf("unreadCount", "finishedUnreadJobs")) {
        if (patch.has(field)) row.put(field, patch.get(field))
    }
    if (patch.has("unreadCount") || patch.has("humanUnreadCount")) {
        val count = patch.optInt("unreadCount", patch.optInt("humanUnreadCount"))
        row.put("humanUnreadCount", if (HubWorker.from(row).effective == "follow") count else 0)
    }
}

internal fun HubUiState.mergeAttention(next: List<HubDevice>): HubUiState {
    if (attentionEdits.isEmpty()) return copy(devices = next)
    val edits = attentionEdits.toMutableMap()
    val devices = next.map { device ->
        val observed = millis(device.snapshot.str("observedAt"))
        var merged = device
        for ((key, edit) in attentionEdits) {
            if (key.first != device.id) continue
            val ack = edit.confirmed ?: continue
            if (observed <= ack.at) {
                merged = merged.patchWorker(key.second, ack::applyTo)
            } else {
                // A later PC edit wins. Never pin this phone's choice indefinitely.
                if (!edit.saving) {
                    if (edit.feedback.isEmpty()) edits.remove(key) else edits[key] = edit.copy(confirmed = null)
                }
            }
        }
        merged
    }
    return copy(devices = devices, attentionEdits = edits)
}

internal fun HubUiState.finishAttention(key: Pair<String, String>, pending: AttentionEdit, ack: AttentionReceipt?, error: String): HubUiState {
    if (attentionEdits[key] !== pending) return this
    val done = if (ack == null) AttentionEdit(feedback = error, failed = true, confirmed = pending.confirmed)
        else AttentionEdit(feedback = "已保存", confirmed = ack)
    return copy(attentionEdits = attentionEdits + (key to done)).mergeAttention(devices)
}
