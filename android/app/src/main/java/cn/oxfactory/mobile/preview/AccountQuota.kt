package cn.oxfactory.mobile.preview

import org.json.JSONObject
import org.json.JSONArray
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.ceil

private val quotaProviders=listOf("codex","agy","glm","kimi")
private val bj=DateTimeFormatter.ofPattern("MM-dd HH:mm",Locale.CHINA).withZone(ZoneId.of("Asia/Shanghai"))
private const val TTL=300_000L
internal fun quotaKey(account:String,device:String)="quota:$account:"+digest(device)
internal fun quotaFresh(savedAt:Long,now:Long,manual:Boolean=false)=savedAt>0 && now>=savedAt && now-savedAt < if(manual)30_000L else TTL
fun quotaTime(ms:Long?)=ms?.takeIf{it in 1_000_000_000_000L..4_000_000_000_000L}?.let{bj.format(Instant.ofEpochMilli(it))} ?: "—"
fun quotaCountdown(reset:Long?,now:Long):String {
    if(reset==null)return "未提供重置时间"
    if(reset<=now)return "已到重置时间，待刷新"
    val minutes=ceil((reset-now)/60_000.0).toLong()
    val d=minutes/1440;val h=minutes%1440/60;val m=minutes%60
    return "距重置 "+when {d>0->"${d}天"+(if(h>0)" ${h}小时" else "");h>0->"${h}小时"+(if(m>0)" ${m}分" else "");else->"${m}分"}
}
fun quotaPercent(v:Double?):String {
    if(v==null || !v.isFinite() || v !in 0.0..100.0)return "暂不可查"
    if(v>0 && v<0.1)return "<0.1%"
    if(v>99.9 && v<100)return ">99.9%"
    return String.format(Locale.ROOT,"%.1f",v).removeSuffix(".0")+"%"
}
data class QuotaWindow(val group:String,val kind:String,val minutes:Int?,val remaining:Double?,val reset:Long?) {
    val label get()=when(kind){"5h"->"5 小时";"week"->"每周";"month"->"月度";"minutes"->minutes?.let{"$it 分钟"}?:"窗口";"primary"->"主窗口";"secondary"->"第二窗口";"plan"->"套餐窗口";else->"窗口 "+kind.removePrefix("window")}
    val groupName get()=when(group){"gemini"->"Gemini";"claude_gpt"->"Claude / GPT";"spark"->"Spark";"models"->"模型";"tools"->"工具";""->"";else->"模型组 "+group.removePrefix("group")}
    fun jsonValue()=json("group" to group,"kind" to kind,"minutes" to minutes,"remainingPercent" to remaining,"resetAt" to reset)
}
data class ProviderQuota(val provider:String,val state:String,val checked:Long,val observed:Long?,val windows:List<QuotaWindow>){
    val name get()=when(provider){"codex"->"Codex";"agy"->"Antigravity";"glm"->"GLM Coding Plan";else->"Kimi"}
}
data class QuotaReport(val checked:Long,val rows:List<ProviderQuota>){
    fun serialize()=json("schema" to 1,"checkedAt" to checked,"accounts" to JSONArray(rows.map{r->
        json("provider" to r.provider,"state" to r.state,"checkedAt" to r.checked,"observedAt" to r.observed,"windows" to JSONArray(r.windows.map{it.jsonValue()}))
    })).toString()
    companion object {
        fun parse(o:JSONObject,stored:Boolean=false):QuotaReport {
            require(o.optInt("schema")==1)
            fun stamp(v:Any?)=(v as? Number)?.toLong()?.takeIf{it in 1_000_000_000_000L..4_000_000_000_000L}
            val checked=requireNotNull(stamp(o.opt("checkedAt")))
            val accounts=o.arr("accounts").objects().take(12).associateBy{it.str("provider")}
            require(accounts.keys.any{it in quotaProviders})
            return QuotaReport(checked,quotaProviders.map{id->
                val a=accounts[id]?:JSONObject();val time=stamp(a.opt("checkedAt"))?:checked
                val status=a.str("state").takeIf{it in setOf("available","login","denied","unconfigured","unavailable")}?:"unavailable"
                val windows=a.arr("windows").objects().take(48).mapNotNull{w->
                    val kind=w.str("kind");if(kind !in setOf("5h","week","month","plan","minutes","primary","secondary")&&!Regex("window[1-6]").matches(kind))return@mapNotNull null
                    val group=w.str("group").takeIf{it in setOf("","models","tools","gemini","claude_gpt","spark")||Regex("group(?:[1-9]|1[0-2])").matches(it)}?:""
                    val pct=(w.opt("remainingPercent") as? Number)?.toDouble()?.takeIf{it.isFinite()&&it in 0.0..100.0}
                    QuotaWindow(group,kind,(w.opt("minutes") as? Number)?.toInt()?.takeIf{it in 1..525600},pct,stamp(w.opt("resetAt")))
                }
                val usable=windows.any{it.remaining!=null}
                val state=if(status=="available"&&!usable)"unavailable" else status
                val observed=when {state=="available"->time;stored&&state=="unavailable"&&usable->stamp(a.opt("observedAt"));else->null}
                ProviderQuota(id,state,time,observed,if(observed!=null)windows else emptyList())
            })
        }
    }
    // Explicit provider logout/unconfigured clears old values. Network/provider failure can retain
    // a timestamped historical reading, never a fresh balance for a potentially changed account.
    fun withHistory(previous:QuotaReport?)=copy(rows=rows.map{r->
        val old=previous?.rows?.find{it.provider==r.provider}
        if(r.state=="unavailable" && old?.observed!=null && old.windows.isNotEmpty()) r.copy(observed=old.observed,windows=old.windows) else r
    })
}
data class QuotaPanelState(val key:String="",val report:QuotaReport?=null,val loading:Boolean=false,val notice:String="")
