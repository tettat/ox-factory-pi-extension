package cn.oxfactory.mobile.preview

import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONObject

/** Browser ticket only. The Hub cookie jar is never attached to the relay client. */
internal class MirrorChannel(private val hub:HubApi,private val device:String){
    private val client=OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).build()
    private val pending=ConcurrentHashMap<String,CompletableDeferred<JSONObject>>()
    private val ready=CompletableDeferred<Unit>()
    private val stopped=AtomicBoolean(false)
    val dirty=Channel<String>(Channel.CONFLATED)
    val disconnected=CompletableDeferred<Unit>()
    @Volatile private var ws:WebSocket?=null
    private var heartbeat:Job?=null
    suspend fun connect(scope:CoroutineScope){
        val ticket=hub.request("/api/browser-ticket",json("deviceId" to device))
        val t=ticket.getString("ticket");require(Regex("[A-Za-z0-9_-]{43}").matches(t))
        val base=ticket.getString("relay").toHttpUrl();val origin=hub.origin.toHttpUrl()
        require(base.username.isEmpty()&&base.password.isEmpty()&&base.encodedPath=="/"&&base.query==null&&base.fragment==null)
        require(base.isHttps || (!origin.isHttps && origin.host==base.host))
        val url=base.newBuilder().encodedPath("/connect").build()
        val req=Request.Builder().url(url).header("Origin",hub.origin).header("Sec-WebSocket-Protocol","ox-browser-v1, t."+t).build()
        check(!stopped.get())
        ws=client.newWebSocket(req,object:WebSocketListener(){
            override fun onOpen(webSocket:WebSocket,response:Response){if(stopped.get()||response.header("Sec-WebSocket-Protocol")!="ox-browser-v1")webSocket.cancel()}
            override fun onMessage(webSocket:WebSocket,text:String){
                if(stopped.get())return
                if(text.length>8500000){close();return}
                try{val m=JSONObject(text);when(m.getString("type")){
                    "ready"->if(m.optBoolean("agentOnline") && m.optString("role") in setOf("owner","operator"))ready.complete(Unit) else close()
                    "agent"->if(!m.optBoolean("online"))close() else Unit
                    "mirrorDirty"->dirty.trySend(m.getString("view"))
                    "reply"->{val call=pending.remove(m.getString("id"));if(m.optBoolean("ok"))call?.complete(m.getJSONObject("data")) else call?.completeExceptionally(IOException(m.optString("error").take(80)))}
                }}catch(_:Exception){close()}
            }
            override fun onFailure(webSocket:WebSocket,t:Throwable,response:Response?){close()}
            override fun onClosed(webSocket:WebSocket,code:Int,reason:String){close()}
            override fun onClosing(webSocket:WebSocket,code:Int,reason:String){close()}
        })
        if(stopped.get()){ws?.cancel();throw IOException("BROWSER_DISCONNECTED")}
        withTimeout(12000){ready.await()}
        heartbeat=scope.launch {while(isActive){delay(9000);if(ws?.send("{\"type\":\"ping\"}")!=true){close();break}}}
    }
    suspend fun call(action:String,body:JSONObject=JSONObject()):JSONObject{
        check(!stopped.get());val id=UUID.randomUUID().toString();val result=CompletableDeferred<JSONObject>()
        pending[id]=result
        try{
            val s=body.put("type","request").put("action",action).put("id",id).toString()
            if(stopped.get()||ws?.send(s)!=true)throw IOException("BROWSER_DISCONNECTED")
            return withTimeout(20000){result.await()}
        }finally{pending.remove(id)}
    }
    fun close(){
        if(!stopped.compareAndSet(false,true))return
        val e=IOException("BROWSER_DISCONNECTED");ready.completeExceptionally(e)
        pending.values.forEach{it.completeExceptionally(e)};pending.clear();heartbeat?.cancel()
        dirty.close();disconnected.complete(Unit);ws?.close(1000,"");client.dispatcher.executorService.shutdown();client.connectionPool.evictAll()
    }
}
