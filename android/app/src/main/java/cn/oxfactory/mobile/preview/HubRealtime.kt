package cn.oxfactory.mobile.preview

import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import okhttp3.*
import org.json.JSONObject
import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/** Same-origin transport only. Never retries an RPC that might have been sent. */
internal class HubRealtime(private val client:OkHttpClient,private val origin:String,
    private val onEvent:(String)->Unit = {}) {
    private val lock=Any()
    private val frames=StateFrames()
    @Volatile var mode="list"
    private val receipts=LinkedHashSet<String>()
    private fun received(id:String)=synchronized(lock){receipts.remove(id)}
    suspend fun awaitReceipt(id:String,ms:Long) {
        val before=version("receipt")
        if(!ready || received(id))return
        withTimeoutOrNull(ms){versions.first{!ready || (it["receipt"]?:0L)!=before && received(id)}}
    }
    fun sleepIfIdle(){
        synchronized(lock){
            if(pending.isNotEmpty() || opening!=null || !ready)return
            val old=socket;socket=null;ready=false;frames.clear();receipts.clear()
            old?.close(1000,"background")
        }
        event("disconnected")
    }
    private val pending=ConcurrentHashMap<String,CompletableDeferred<JSONObject>>()
    private val versions=MutableStateFlow<Map<String,Long>>(emptyMap())
    @Volatile var ready=false;private set
    @Volatile private var closed=false
    @Volatile private var socket:WebSocket?=null
    private var opening:CompletableDeferred<Boolean>?=null
    private var retryAt=0L
    fun version(topic:String)=versions.value[topic]?:0L
    private fun event(topic:String) {
        synchronized(lock){versions.value=versions.value.toMutableMap().apply{put(topic,(get(topic)?:0L)+1)}}
        onEvent(topic)
    }
    suspend fun awaitChange(topic:String,since:Long,millis:Long) {
        if(millis<=0 || version(topic)!=since)return
        withTimeoutOrNull(millis){versions.first{(it[topic]?:0L)!=since}}
    }
    private suspend fun connect():Boolean {
        val openingNow=synchronized(lock) {
            if(ready)return true
            if(closed || System.currentTimeMillis()<retryAt)return false
            opening ?: CompletableDeferred<Boolean>().also { deferred->
                opening=deferred
                val request=Request.Builder().url(origin+"/api/realtime").header("Origin",origin).build()
                socket=client.newWebSocket(request,object:WebSocketListener(){
                    override fun onMessage(ws:WebSocket,text:String) {
                        if(socket!==ws)return
                        if(text.length>16*1024*1024){ws.close(1009,"TOO_LARGE");return}
                        val v=runCatching{JSONObject(text)}.getOrNull()?:run{ws.close(1008,"INVALID_FRAME");return}
                        when(v.str("type")) {
                            "ready"->if(v.optInt("version")==1){synchronized(lock){if(socket!==ws||closed)return;ready=true;retryAt=0;opening=null;deferred.complete(true)};event("connected")}
                            "response"->pending.remove(v.str("id"))?.complete(v)
                            "event"->{
                                val topic=v.str("topic")
                                if(topic=="receipt" && v.str("id").isNotBlank())synchronized(lock){
                                    receipts.add(v.str("id"))
                                    if(receipts.size>128)receipts.remove(receipts.first())
                                }
                                if(topic in setOf("state","receipt","phone-tools"))event(topic)
                            }
                        }
                    }
                    override fun onFailure(ws:WebSocket,t:Throwable,response:Response?){lost(ws,deferred)}
                    override fun onClosing(ws:WebSocket,code:Int,reason:String){ws.close(code,"");lost(ws,deferred)}
                    override fun onClosed(ws:WebSocket,code:Int,reason:String){lost(ws,deferred)}
                })
            }
        }
        return withTimeoutOrNull(2000){openingNow.await()}?:run {
            synchronized(lock){if(opening===openingNow){socket?.cancel();opening=null;retryAt=System.currentTimeMillis()+5000;openingNow.complete(false)}}
            false
        }
    }
    private fun lost(ws:WebSocket,deferred:CompletableDeferred<Boolean>) {
        synchronized(lock){
            deferred.complete(false)
            if(socket!==ws)return
            socket=null;ready=false;frames.clear();receipts.clear();opening=null;retryAt=System.currentTimeMillis()+3000
            pending.values.forEach{it.completeExceptionally(HubFailure(503,"REALTIME_DISCONNECTED",true))};pending.clear()
        }
        // Wake every consumer on a lost connection; nobody must wait an old poll
        // period before discovering that a reconnect is required.
        listOf("state","receipt","phone-tools","disconnected").forEach(::event)
    }
    suspend fun request(path:String,body:JSONObject?,csrf:String):JSONObject? {
        if(!connect())return null // no RPC attempted: safe to use the HTTP lane
        val id=UUID.randomUUID().toString();val result=CompletableDeferred<JSONObject>()
        val envelope=json("id" to id,"method" to if(body==null)"GET" else "POST","path" to path,"csrf" to csrf)
        if(body!=null)envelope.put("body",body)
        if(path=="/api/state" && origin==CLOUD_LINK){frames.attach(envelope);envelope.put("mode",mode)}
        val active=socket?:return null
        synchronized(lock){
            if(pending.size>=32)throw HubFailure(429,"RPC_BUSY")
            if(socket!==active || !ready)return null
            pending[id]=result
            if(!active.send(envelope.toString())){pending.remove(id);throw HubFailure(503,"REALTIME_DISCONNECTED",body!=null)}
        }
        try {
            val response=withTimeoutOrNull(if(body==null)12000L else 30000L){result.await()}?:run {
                active.cancel()
                throw HubFailure(504,"REALTIME_TIMEOUT",body!=null)
            }
            val status=response.optInt("status",502);val data=response.obj("body")
            if(status !in 200..299)throw HubFailure(status,data.str("error","INVALID_RESPONSE"),data.optBoolean("mayHaveExecuted"))
            if(path=="/api/state" && origin==CLOUD_LINK)return frames.apply(response)
            return data
        }finally{pending.remove(id)}
    }
    fun close(){synchronized(lock){closed=true;ready=false;frames.clear();receipts.clear();socket?.cancel();opening?.complete(false);opening=null;pending.values.forEach{it.completeExceptionally(IOException("连接已切换"))};pending.clear()}}
}
