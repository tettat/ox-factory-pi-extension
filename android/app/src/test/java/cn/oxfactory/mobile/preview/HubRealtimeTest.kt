package cn.oxfactory.mobile.preview

import kotlinx.coroutines.*
import okhttp3.*
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.After
import org.junit.Before
import org.junit.Test
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

class HubRealtimeTest {
    private lateinit var server:MockWebServer
    private lateinit var client:OkHttpClient
    private lateinit var trust:HandshakeCertificates
    private val peers=LinkedBlockingQueue<WebSocket>()
    private val open=mutableListOf<HubRealtime>()
    private val origin get()=server.url("/").toString().trimEnd('/')
    @Before fun setup(){
        val cert=HeldCertificate.Builder().commonName("localhost").addSubjectAlternativeName("localhost").addSubjectAlternativeName("127.0.0.1").build()
        trust=HandshakeCertificates.Builder().addTrustedCertificate(cert.certificate).build()
        server=MockWebServer().apply{useHttps(HandshakeCertificates.Builder().heldCertificate(cert).build().sslSocketFactory(),false);start()}
        client=OkHttpClient.Builder().sslSocketFactory(trust.sslSocketFactory(),trust.trustManager).retryOnConnectionFailure(false).build()
    }
    @After fun stop(){while(peers.isNotEmpty())peers.poll()?.close(1000,"");open.forEach{it.close()};client.connectionPool.evictAll();server.shutdown();client.dispatcher.executorService.shutdown()}
    private fun upgrade(answer:(WebSocket,JSONObject)->Unit={ws,v->ws.send(json("type" to "response","id" to v.str("id"),"status" to 200,"body" to json("path" to v.str("path"))).toString())}) {
        server.enqueue(MockResponse().withWebSocketUpgrade(object:WebSocketListener(){
            override fun onOpen(ws:WebSocket,response:Response){peers.put(ws);ws.send("{\"type\":\"ready\",\"version\":1}")}
            override fun onMessage(ws:WebSocket,text:String){answer(ws,JSONObject(text))}
        }))
    }
    private fun transport()=HubRealtime(client,origin).also{open.add(it)}
    @Test fun multiplexesAndUsesSameOrigin()=runBlocking {
        upgrade();val transport=transport()
        val responses=(1..12).map{i->async{transport.request("/api/commands/id_$i",null,"fixture-csrf")!!.str("path")}}.awaitAll()
        assertEquals((1..12).map{"/api/commands/id_$it"},responses)
        val handshake=server.takeRequest();assertEquals("/api/realtime",handshake.path);assertEquals(origin,handshake.getHeader("Origin"));assertEquals(1,server.requestCount)
    }
    @Test fun csrfAndBodyTravelInFrameNotUrl()=runBlocking {
        var received=JSONObject();upgrade{ws,v->received=v;ws.send(json("type" to "response","id" to v.str("id"),"status" to 200,"body" to json("ok" to true)).toString())}
        assertTrue(transport().request("/api/commands",json("id" to "same-operation"),"fixture-csrf")!!.optBoolean("ok"))
        assertEquals("fixture-csrf",received.str("csrf"));assertEquals("same-operation",received.obj("body").str("id"));assertEquals("/api/realtime",server.takeRequest().path)
    }
    @Test fun eventArrivingBeforeWaitIsNotLostAndTopicsAreIndependent()=runBlocking {
        upgrade();val t=transport();t.request("/api/me",null,"");val phone=t.version("phone-tools");val state=t.version("state")
        peers.peek().send("{\"type\":\"event\",\"topic\":\"phone-tools\"}")
        withTimeout(1500){while(t.version("phone-tools")==phone)delay(5)}
        withTimeout(100){t.awaitChange("phone-tools",phone,5000)}
        assertEquals(state,t.version("state"))
    }
    @Test fun errorResponseIsNotAReconnectOrSuccessfulSend()=runBlocking {
        upgrade{ws,v->ws.send(json("type" to "response","id" to v.str("id"),"status" to 403,"body" to json("error" to "CSRF_REJECTED")).toString())}
        try{transport().request("/api/commands",JSONObject(),"wrong");fail()}catch(e:HubFailure){assertEquals(403,e.status);assertEquals("CSRF_REJECTED",e.code)}
        assertEquals(1,server.requestCount)
    }
    @Test fun lostWriteDoesNotFallbackAndReplayHttp()=runBlocking {
        var writes=0;upgrade{ws,_->writes++;ws.close(1011,"fixture disconnect")}
        val vault=object:CookieStorage{override fun read()=JSONObject();override fun write(value:JSONObject){}}
        val api=HubApi(origin,vault,true){it.sslSocketFactory(trust.sslSocketFactory(),trust.trustManager)}
        try{withTimeout(3000){api.request("/api/commands",json("id" to "stable-id"))};fail()}catch(e:HubFailure){assertTrue(e.uncertain)}finally{api.close()}
        assertEquals(1,writes);assertEquals(1,server.requestCount)
    }
    @Test fun unsupportedUpgradeFallsBackBeforeWriteOnly()=runBlocking {
        server.enqueue(MockResponse().setResponseCode(404));server.enqueue(MockResponse().setBody("{\"ok\":true}"))
        val vault=object:CookieStorage{override fun read()=JSONObject();override fun write(value:JSONObject){}}
        val api=HubApi(origin,vault,true){it.sslSocketFactory(trust.sslSocketFactory(),trust.trustManager)}
        try{assertTrue(api.request("/api/commands",json("id" to "one-write")).optBoolean("ok"))}finally{api.close()}
        assertEquals("/api/realtime",server.takeRequest().path);assertEquals("POST",server.takeRequest().method);assertEquals(2,server.requestCount)
    }
}
