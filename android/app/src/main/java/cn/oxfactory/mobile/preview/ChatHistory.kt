package cn.oxfactory.mobile.preview

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.json.JSONObject

internal const val CHAT_PAGE_SIZE = 60
data class LocalBoundary(val time:Long, val id:String)
data class LocalChatPage(val rows:List<MessageEntry>,val next:LocalBoundary?)

/** Per visit, never shared between device/account/session scopes. */
data class ChatHistory(
    val visit:Long=0, val before:LocalBoundary?=null, val next:String="",
    val revision:String="", val headKeys:Set<String> = emptySet(), val advanced:Boolean=false,
    val loading:Boolean=false, val retry:Boolean=false, val legacy:Boolean=false
) {
    val hasMore get()=before!=null || next.isNotEmpty()
    fun head(result:JSONObject):ChatHistory {
        val from=result.str("deltaFrom")
        require(from.isEmpty() || from==revision) { "会话已变化，请重新加载" }
        val keys=result.arr("headKeys").let { a-> (0 until a.length()).map {a.optString(it)}.toSet() }
        // If a burst displaced the entire previous head, bridge that gap on
        // the next scroll. Normal live refreshes keep the oldest remote cursor.
        val keep=(advanced || loading && next.isNotBlank()) && keys.any {it in headKeys}
        return copy(revision=result.str("revision"),headKeys=keys,
            next=if(keep)next else result.str("next"),advanced=keep)
    }
    fun older(cursor:String,result:JSONObject):ChatHistory {
        if(cursor.isEmpty() || cursor!=next)return this
        val following=result.str("next")
        require(following!=cursor) {"历史分页未前进"}
        return copy(next=following,advanced=true)
    }
}

internal fun appendWindow(existing:List<MessageEntry>,canonical:List<MessageEntry>):List<MessageEntry> {
    if(canonical.isEmpty())return existing
    val rows=existing.associateByTo(LinkedHashMap()){it.id}
    canonical.forEach {rows[it.id]=it}
    return rows.values.sortedWith(messageChronology)
}

// One in-flight read per scope with at most one newer snapshot waiting.
// Nothing in this lane owns the foreground detail mutex or the SQLite lock.
internal class ReadLane(private val scope:CoroutineScope) {
    private val pending=mutableMapOf<String,suspend ()->Unit>()
    private val running=mutableSetOf<String>()
    fun offer(key:String,block:suspend ()->Unit) {
        synchronized(this){
            pending[key]=block
            if(!running.add(key))return
        }
        drain(key)
    }

    private fun drain(key:String) {
        scope.launch {
            try {
                while(true) {
                    val next=synchronized(this@ReadLane){pending.remove(key)} ?: break
                    next()
                }
            } finally {
                // A timeout/cancellation cannot leave this scope permanently
                // marked busy. Resolve a concurrent offer under the same lock.
                val again=synchronized(this@ReadLane) {
                    if(pending.containsKey(key))true else {running.remove(key);false}
                }
                if(again)drain(key)
            }
        }
    }
}
