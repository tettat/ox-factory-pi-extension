package cn.oxfactory.mobile.preview

import org.json.JSONArray
import org.json.JSONObject
import java.io.EOFException
import java.io.IOException
import java.net.ConnectException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.UUID
import javax.net.ssl.SSLException

private const val WEEK_MS=604800000L
private val publicCode=Regex("[A-Z][A-Z0-9_]{1,55}")
private val requestUuid=Regex("[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")
internal fun diagnosticCode(e:Throwable):String = when(e) {
    is HubFailure -> e.code.takeIf{publicCode.matches(it)} ?: "HUB_ERROR"
    is UnknownHostException -> "DNS_FAILED"
    is SSLException -> "TLS_FAILED"
    is SocketTimeoutException -> "NETWORK_TIMEOUT"
    is ConnectException -> "CONNECT_FAILED"
    is EOFException -> "CONNECTION_CLOSED"
    is SocketException -> "SOCKET_ERROR"
    is IOException -> "IO_ERROR"
    else -> "LOCAL_ERROR"
}
internal fun diagnosticTransport(a:HubApi)=when {
    a.origin==HOME_LAN_HTTP_ORIGIN && a.realtimeConnected -> "lan-ws"
    a.origin==HOME_LAN_HTTP_ORIGIN && a.realtimeEnabled -> "lan-fallback"
    a.origin==HOME_LAN_HTTP_ORIGIN -> "lan-http"
    a.origin=="https://hub.example.com" -> "cloud-https"
    else -> "https"
}
internal fun diagnosticDeviceIssue(online:Boolean,reachable:Boolean,heartbeatAge:Long):String? = when {
    online -> null
    heartbeatAge < 0 -> "NO_HEARTBEAT"
    heartbeatAge >= 20000 -> "HEARTBEAT_STALE"
    !reachable -> "FACTORY_UNREACHABLE"
    else -> "DEVICE_OFFLINE"
}

/** Private, bounded, persisted outbox. No request bodies or exception messages.
 * Normal healthy polls do not write anything. Reopening the app preserves both
 * the outage start and unacknowledged events, scoped to the original pairing. */
internal class MobileDiagnostics(private val read:(String)->String,private val write:(String,String)->Unit,
    private val build:Int,private val clock:()->Long=System::currentTimeMillis) {
    private val data=object:LinkedHashMap<String, JSONObject>(16,0.75f,true) {
        override fun removeEldestEntry(eldest:MutableMap.MutableEntry<String,JSONObject>?)=size>12
    }
    private fun key(scope:String)="mobile-diagnostics:v1:$scope"
    private fun bucket(scope:String)=data.getOrPut(scope){
        runCatching{JSONObject(read(key(scope)))}.getOrElse{JSONObject()}
    }
    private fun save(scope:String,b:JSONObject){write(key(scope),b.toString())}
    private fun recent(b:JSONObject,now:Long) = b.optJSONArray("events")?.let{a->
        (0 until a.length()).mapNotNull{a.optJSONObject(it)}.filter{it.optLong("at")>=now-WEEK_MS}
    }.orEmpty()
    private fun append(b:JSONObject,at:Long,stage:String,code:String,http:Int,ms:Long,age:Long,lane:String,operation:String?) {
        val e=JSONObject().put("id",UUID.randomUUID().toString()).put("at",at).put("stage",stage)
            .put("code",code.takeIf{publicCode.matches(it)}?:"LOCAL_ERROR").put("http",http.coerceIn(0,599))
            .put("ms",ms.coerceIn(0,WEEK_MS)).put("age",age.coerceIn(-1,WEEK_MS))
            .put("transport",lane).put("build",build)
        if(operation!=null && requestUuid.matches(operation.removePrefix("voice-")))e.put("operation",operation)
        b.put("events",JSONArray(recent(b,at).takeLast(127)+e))
    }
    @Synchronized fun issue(scope:String,stage:String,code:String,lane:String,http:Int=0,ms:Long=0,age:Long=-1,operation:String?=null) {
        val b=bucket(scope);append(b,clock(),stage,code,http,ms,age,lane,operation);save(scope,b)
    }
    @Synchronized fun transition(scope:String,stage:String,code:String?,lane:String,http:Int=0,ms:Long=0,age:Long=-1,operation:String?=null) {
        val b=bucket(scope);val open=b.optJSONObject("open")?:JSONObject();val prior=open.optJSONObject(stage)
        if(code==null && prior==null || code!=null && prior?.optString("code")==code)return
        val at=clock();val since=prior?.optLong("since")?:at
        if(code==null)open.remove(stage) else open.put(stage,JSONObject().put("code",code).put("since",since))
        b.put("open",open);append(b,at,stage,code?:"RECOVERED",http,if(code==null)at-since else ms,age,lane,operation);save(scope,b)
    }
    @Synchronized fun pending(scope:String)=JSONArray(recent(bucket(scope),clock()).take(16))
    @Synchronized fun acknowledge(scope:String,ids:Set<String>) {
        val b=bucket(scope);b.put("events",JSONArray(recent(b,clock()).filter{it.optString("id") !in ids}));save(scope,b)
    }
}
