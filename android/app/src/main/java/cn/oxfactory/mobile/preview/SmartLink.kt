package cn.oxfactory.mobile.preview

import org.json.JSONObject
import org.json.JSONArray
import java.util.concurrent.TimeUnit

internal const val CLOUD_LINK = "https://hub.example.com"
internal fun smartTransport(origin:String?,lan:Boolean) = origin==CLOUD_LINK || origin==HOME_LAN_HTTP_ORIGIN && lan
internal enum class LinkPhase { LIVE, LIST, IDLE, BACKGROUND, SLEEP }
internal fun linkPhase(foreground:Boolean,chat:Boolean,pending:Boolean,inactive:Long,away:Long):LinkPhase = when {
    pending -> LinkPhase.LIVE
    !foreground -> if(away >= 180_000) LinkPhase.SLEEP else LinkPhase.BACKGROUND
    inactive >= 60_000 -> LinkPhase.IDLE
    chat -> LinkPhase.LIVE
    else -> LinkPhase.LIST
}
internal fun watchdog(phase:LinkPhase,ws:Boolean,budget:Int,failures:Int):Long {
    if(phase==LinkPhase.SLEEP)return 300_000
    val base=when(phase){
        LinkPhase.LIVE -> if(ws)10_000L else 4500L
        LinkPhase.LIST -> if(ws)15_000L else 8000L
        LinkPhase.IDLE -> if(ws)25_000L else 16_000L
        else -> 45_000L
    }
    val scale=if(phase==LinkPhase.LIVE || ws)1 else 1+budget.coerceIn(0,2)
    return minOf(120_000L,base*scale*(1L shl failures.coerceIn(0,4)))
}

// A bounded, per-account/per-worker local history. No names or messages in the scores.
internal fun recentVisits(encoded:String,now:Long):List<Long> =
    encoded.split(',').mapNotNull {it.toLongOrNull()}.filter { now-it in 0 until TimeUnit.DAYS.toMillis(7) }.takeLast(24)
internal fun previewBoost(visits:Int):Long = minOf(30_000L,visits.coerceAtLeast(0)*3000L)
internal fun previewInterval(phase:LinkPhase,budget:Int):Long? = when {
    budget>=2 || phase!=LinkPhase.LIST -> null
    budget>=1 -> 60_000L
    else -> 15_000L
}

// The wire base must never be the view modified by optimistic read markers.
// Only explicitly named arrays can contain reference slots. Missing/invalid
// bases force one authoritative read; a removed row/device is never retained.
internal class StateFrames {
    private var token=""
    private var saved=""
    @Synchronized fun attach(request:JSONObject) {request.put("delta",1);if(token.isNotBlank())request.put("base",token)}
    @Synchronized fun clear(){ token="";saved="" }
    @Synchronized fun apply(response:JSONObject):JSONObject {
        val data=response.obj("body")
        try {
            if(response.has("base")){
                require(token.isNotEmpty() && response.str("base")==token)
                val old=JSONObject(saved).arr("devices").objects().associateBy {it.str("id")}
                for(d in data.arr("devices").objects()){
                    val reuse=d.optJSONArray("reuse")?:continue
                    d.remove("reuse")
                    val prev=old[d.str("id")]?.obj("snapshot")?:error("missing device")
                    for(i in 0 until reuse.length()){
                        val name=reuse.getString(i)
                        require(name in setOf("workers","tasks","requests","jobs","projects"))
                        val a=d.getJSONObject("snapshot").getJSONArray(name)
                        val b=prev.getJSONArray(name)
                        for(j in 0 until a.length())if(a.isNull(j)){require(!b.isNull(j));a.put(j,b.get(j))}
                    }
                }
            }
            token=response.str("token")
            saved=if(token.isNotEmpty())data.toString() else ""
            return data
        } catch(e:Exception) {clear();throw HubFailure(503,"STATE_REBASE")}
    }
}

internal fun approvalResult(reply:JSONObject,id:String,allow:Boolean):Boolean {
    require(reply.str("requestId")==id && reply.opt("allow")==allow && reply.opt("resolved") is Boolean){"授权回执不匹配"}
    return reply.getBoolean("resolved")
}
