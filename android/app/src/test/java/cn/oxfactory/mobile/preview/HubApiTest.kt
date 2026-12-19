package cn.oxfactory.mobile.preview

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.After
import org.junit.Before
import org.junit.Test

class HubApiTest {
    private lateinit var server: MockWebServer
    private lateinit var api: HubApi
    private lateinit var trust: HandshakeCertificates
    private var stored=JSONObject()
    private val vault=object:CookieStorage {override fun read()=JSONObject(stored.toString());override fun write(value:JSONObject) {stored=JSONObject(value.toString())}}
    private fun newApi(origin:String)=HubApi(origin,vault) {b->b.sslSocketFactory(trust.sslSocketFactory(),trust.trustManager)}
    @Before fun setup() {
        val cert=HeldCertificate.Builder().commonName("localhost").addSubjectAlternativeName("localhost").addSubjectAlternativeName("127.0.0.1").build()
        val tls=HandshakeCertificates.Builder().heldCertificate(cert).build()
        trust=HandshakeCertificates.Builder().addTrustedCertificate(cert.certificate).build()
        server=MockWebServer().apply {useHttps(tls.sslSocketFactory(),false);start()}
        api=newApi(server.url("/").toString().trimEnd('/'))
    }
    @After fun stop() {server.shutdown()}
    private fun respond(body:String,status:Int=200)=server.enqueue(MockResponse().setResponseCode(status).setHeader("Content-Type","application/json").setBody(body))
    @Test fun readRecoveryDoesNotReuseAnotherIdleSocket()=runBlocking {
        server.protocols=listOf(okhttp3.Protocol.HTTP_1_1)
        val first=java.util.concurrent.atomic.AtomicBoolean(true)
        val a=HubApi(api.origin,vault){b->b.sslSocketFactory(trust.sslSocketFactory(),trust.trustManager).addInterceptor {chain->
            if(chain.request().url.encodedPath=="/api/state"&&first.getAndSet(false))throw java.io.IOException("synthetic stale read",java.io.EOFException())
            chain.proceed(chain.request())
        }}
        respond("{}");a.request("/api/warm");assertEquals(0,server.takeRequest().sequenceNumber)
        respond("{\"ok\":true}");assertTrue(a.request("/api/state").optBoolean("ok"));assertEquals(0,server.takeRequest().sequenceNumber)
        assertEquals(2,server.requestCount)
    }
    @Test fun voiceWriteNeverBorrowsIdleReadSocketAndRetainsSteerIdentity()=runBlocking {
        server.protocols=listOf(okhttp3.Protocol.HTTP_1_1)
        respond("{\"ok\":true}");api.request("/api/state");assertEquals(0,server.takeRequest().sequenceNumber)
        val envelope=HubApi.envelope("factory_voice","talk.send",json("worker" to "qa","message" to "synthetic voice","mode" to "steer")).put("id","voice-test-original-id")
        repeat(2){respond("{\"command\":{\"state\":\"done\"}}");api.submit(envelope);val request=server.takeRequest();assertEquals(0,request.sequenceNumber);val body=JSONObject(request.body.readUtf8());assertEquals("voice-test-original-id",body.str("id"));assertEquals("steer",body.obj("body").str("mode"))}
    }
    @Test fun explicitRetryOfMissingReceiptUsesSameIdAndBodyOnlyOnce()=runBlocking {
        val original=HubApi.envelope("factory_retry","talk.send",json("worker" to "qa","message" to "synthetic only","mode" to "queue")).put("createdAt",1)
        respond("{\"error\":\"NOT_FOUND\"}",404);respond("{\"command\":{\"state\":\"done\",\"result\":{\"ok\":true,\"data\":{\"request\":{\"id\":\"request_same\"}}}}}")
        assertEquals("request_same",api.retryOriginal(original).obj("request").str("id"))
        assertEquals("GET",server.takeRequest().method);val post=server.takeRequest();assertEquals("POST",post.method)
        val sent=JSONObject(post.body.readUtf8());assertEquals(original.str("id"),sent.str("id"));assertEquals(original.obj("body").toString(),sent.obj("body").toString())
        assertEquals(1,original.getLong("createdAt"));assertEquals(2,server.requestCount)
    }
    @Test fun explicitRetryOfKnownReceiptDoesNotSendAgain()=runBlocking {
        respond("{\"command\":{\"state\":\"done\",\"result\":{\"ok\":true,\"data\":{}}}}")
        api.retryOriginal(HubApi.envelope("factory_retry","talk.send",json("message" to "synthetic")))
        assertEquals(1,server.requestCount);assertEquals("GET",server.takeRequest().method)
    }
    @Test fun explicitRetryCannotTurnAuthOrServerFailureIntoPost()=runBlocking {
        for(status in listOf(401,403,503,404)) {
            respond("{\"error\":\"NOT_A_MISSING_RECEIPT\"}",status)
            assertTrue(runCatching {api.retryOriginal(HubApi.envelope("factory_retry","talk.send",JSONObject()))}.exceptionOrNull() is HubFailure)
            assertEquals("GET",server.takeRequest().method)
        }
        assertEquals(4,server.requestCount)
    }
    @Test fun terminalUncertaintyDoesNotMintASecondBusinessRequest()=runBlocking {
        respond("{\"command\":{\"state\":\"failed\",\"result\":{\"ok\":false,\"error\":\"COMMAND_EXPIRED\",\"mayHaveExecuted\":true}}}")
        val error=runCatching {api.retryOriginal(HubApi.envelope("factory_retry","talk.send",JSONObject()))}.exceptionOrNull()
        assertTrue(error is HubFailure && error.uncertain);assertEquals(1,server.requestCount);assertEquals("GET",server.takeRequest().method)
    }
    @Test fun loginCsrfAndSecureCookieRoundtrip()=runBlocking {
        server.enqueue(MockResponse().setHeader("Set-Cookie","__Host-oxmobile=test-session; Max-Age=86400; Path=/; Secure; HttpOnly; SameSite=Strict").setBody("{\"ok\":true}"))
        respond("{\"id\":\"s\",\"principalId\":\"p\",\"csrf\":\"csrf-value\"}")
        api.login("test-code");val login=server.takeRequest();val me=server.takeRequest()
        assertEquals(api.origin,login.getHeader("Origin"));assertTrue(me.getHeader("Cookie")!!.contains("__Host-oxmobile=test-session"));assertEquals("csrf-value",api.csrf)
        respond("{\"command\":{\"id\":\"abcdefgh\",\"state\":\"queued\"}}",202)
        api.submit(HubApi.envelope("pc","talk.send",json("worker" to "w","message" to "hello")))
        assertEquals("csrf-value",server.takeRequest().getHeader("x-ox-csrf"));assertFalse(stored.toString().contains("test-code"))
    }
    @Test fun temporaryServerFailureDoesNotEraseSession()=runBlocking {
        stored.put(api.origin,org.json.JSONArray(listOf("__Host-oxmobile=test-session; Max-Age=86400; Path=/; Secure; HttpOnly")))
        respond("{\"error\":\"HUB_BUSY\"}",503)
        val failure=runCatching {api.me()}.exceptionOrNull();assertTrue(failure is HubFailure);assertTrue(stored.toString().contains("test-session"))
    }
    @Test fun disconnectedReadGetsOneFreshConnectionAttempt()=runBlocking {
        server.protocols=listOf(okhttp3.Protocol.HTTP_1_1)
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        respond("{\"ok\":true}")
        assertTrue(api.request("/api/state").optBoolean("ok"))
        assertEquals(2,server.requestCount)
        repeat(2){assertEquals("GET",server.takeRequest().method)}
    }
    @Test fun readRecoveryIsBoundedToOneExtraAttempt()=runBlocking {
        server.protocols=listOf(okhttp3.Protocol.HTTP_1_1)
        repeat(2){server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))}
        assertTrue(runCatching {api.request("/api/state")}.exceptionOrNull() is java.io.IOException)
        assertEquals(2,server.requestCount)
    }
    @Test fun disconnectedBusinessPostIsNeverAutomaticallyRepeated()=runBlocking {
        server.protocols=listOf(okhttp3.Protocol.HTTP_1_1)
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        respond("{\"command\":{\"state\":\"done\"}}")
        assertTrue(runCatching {api.submit(HubApi.envelope("pc","talk.send",json("worker" to "w","message" to "fixture only")))}.exceptionOrNull() is java.io.IOException)
        assertEquals(1,server.requestCount)
        assertEquals("POST",server.takeRequest().method)
    }
    @Test fun redirectsAreNotFollowedAndInsecureCookiesRejected()=runBlocking {
        server.enqueue(MockResponse().setResponseCode(302).setHeader("Location","https://evil.invalid").setHeader("Set-Cookie","bad=plain; Path=/").setBody("{\"error\":\"REDIRECT\"}"))
        assertTrue(runCatching {api.me()}.exceptionOrNull() is HubFailure);assertEquals(1,server.requestCount);assertFalse(stored.toString().contains("plain"))
    }
    @Test fun commandTerminalFailureKeepsUncertainty()=runBlocking {
        val initial=json("id" to "abcdefgh","state" to "failed","result" to json("ok" to false,"error" to "COMMAND_EXPIRED","mayHaveExecuted" to true))
        val failure=runCatching {api.awaitReceipt(initial)}.exceptionOrNull() as HubFailure
        assertTrue(failure.uncertain);assertEquals(0,server.requestCount)
    }
    @Test fun commandCompletionIsReceiptNotModelCompletion()=runBlocking {
        val result=api.awaitReceipt(json("state" to "done","result" to json("ok" to true,"data" to json("request" to json("id" to "r","status" to "queued")))))
        assertEquals("queued",result.obj("request").str("status"))
    }
    @Test fun transientAvatarReadsDoNotSendTheDetailOnlyBackgroundFlag()=runBlocking {
        respond("{\"command\":{\"state\":\"done\",\"result\":{\"ok\":true,\"data\":{\"avatars\":[]}}}}")
        api.command("pc","avatars.read",json("workers" to org.json.JSONArray(listOf("w"))))
        val request=server.takeRequest();val envelope=JSONObject(request.body.readUtf8())
        assertEquals("/api/commands",request.path);assertEquals("avatars.read",envelope.str("action"))
        assertFalse(envelope.has("background"));assertEquals("w",envelope.obj("body").arr("workers").getString(0))
    }
    @Test fun invalidBackgroundCommandIsRejectedBeforeNetwork()=runBlocking {
        assertTrue(runCatching {api.command("pc","avatars.read",json("workers" to org.json.JSONArray(listOf("w"))),background=true)}.exceptionOrNull() is IllegalArgumentException)
        assertTrue(runCatching {api.command("pc","worker.detail",json("worker" to "w","readHistory" to true),background=true)}.exceptionOrNull() is IllegalArgumentException)
        assertEquals(0,server.requestCount)
    }
    @Test fun previewPrefetchRetainsTheSupportedBackgroundFlag()=runBlocking {
        respond("{\"command\":{\"state\":\"done\",\"result\":{\"ok\":true,\"data\":{}}}}")
        api.command("pc","worker.detail",json("worker" to "w","preview" to true),background=true)
        val envelope=JSONObject(server.takeRequest().body.readUtf8())
        assertTrue(envelope.optBoolean("background"));assertTrue(envelope.obj("body").optBoolean("preview"))
    }
    private fun savedSession(origin:String=api.origin) {
        stored.put(origin,org.json.JSONArray(listOf("__Host-oxmobile=saved-session; Max-Age=86400; Path=/; Secure; HttpOnly")))
    }
    @Test fun reconnectUsesExistingSessionWithoutPasswordOrNewLogin()=runBlocking {
        savedSession();respond("{\"id\":\"same-session\",\"principalId\":\"owner\",\"csrf\":\"fresh-csrf\"}")
        val reconstructed=newApi(api.origin)
        assertEquals("same-session",reconstructed.connect().str("id"))
        val request=server.takeRequest();assertEquals("GET",request.method);assertEquals("/api/me",request.path)
        assertTrue(request.getHeader("Cookie")!!.contains("saved-session"));assertEquals("fresh-csrf",reconstructed.csrf)
        assertEquals(1,server.requestCount)
    }
    @Test fun validSessionDoesNotResendEvenAnEnteredPassword()=runBlocking {
        savedSession();respond("{\"id\":\"same-session\",\"principalId\":\"owner\"}")
        api.connect("not-needed-password")
        val request=server.takeRequest();assertEquals("GET",request.method);assertEquals(0L,request.bodySize)
        assertEquals(1,server.requestCount);assertFalse(stored.toString().contains("not-needed-password"))
    }
    @Test fun firstConnectionWithoutPasswordDoesNotMakeNetworkRequests()=runBlocking {
        val error=runCatching {api.connect()}.exceptionOrNull()
        assertTrue(error is IllegalArgumentException);assertEquals("首次连接此入口，请输入配对密码",error!!.message)
        assertEquals(0,server.requestCount)
    }
    @Test fun switchingOriginNeverBorrowsAnotherHubsSession()=runBlocking {
        savedSession("https://another-hub.example")
        assertFalse(api.hasSavedSession());assertTrue(runCatching {api.connect()}.exceptionOrNull() is IllegalArgumentException)
        assertEquals(0,server.requestCount);assertTrue(stored.has("https://another-hub.example"))
    }
    @Test fun changingPortNeverBorrowsThePreviousPortsSession()=runBlocking {
        savedSession("https://localhost:${if(server.port==443) 444 else 443}")
        assertFalse(api.hasSavedSession());assertTrue(runCatching {api.connect()}.exceptionOrNull() is IllegalArgumentException)
        assertEquals(0,server.requestCount)
    }
    @Test fun expiredSessionRequiresPasswordWithoutDeletingOtherSessions()=runBlocking {
        savedSession();savedSession("https://another-hub.example");respond("{\"error\":\"UNAUTHORIZED\"}",401)
        assertEquals(401,(runCatching {api.connect()}.exceptionOrNull() as HubFailure).status)
        assertEquals(1,server.requestCount);assertTrue(stored.has("https://another-hub.example"))
    }
    @Test fun expiredSessionCanBeRepairedWithExplicitPassword()=runBlocking {
        savedSession();respond("{\"error\":\"UNAUTHORIZED\"}",401)
        server.enqueue(MockResponse().setHeader("Set-Cookie","__Host-oxmobile=new-session; Max-Age=86400; Path=/; Secure; HttpOnly; SameSite=Strict").setBody("{\"ok\":true}"))
        respond("{\"id\":\"new-id\",\"principalId\":\"owner\",\"csrf\":\"new-csrf\"}")
        assertEquals("new-id",api.connect(" explicit-code ").str("id"))
        assertEquals("GET",server.takeRequest().method)
        val login=server.takeRequest();assertEquals("POST",login.method);assertEquals("/api/login",login.path)
        assertEquals("explicit-code",JSONObject(login.body.readUtf8()).str("code"))
        assertTrue(server.takeRequest().getHeader("Cookie")!!.contains("new-session"))
        assertFalse(stored.toString().contains("saved-session"));assertFalse(stored.toString().contains("explicit-code"))
    }
    @Test fun transientFailureDoesNotFallBackToPasswordLogin()=runBlocking {
        savedSession();respond("{\"error\":\"HUB_BUSY\"}",503)
        assertEquals(503,(runCatching {api.connect("never-send-this")}.exceptionOrNull() as HubFailure).status)
        val request=server.takeRequest();assertEquals("GET",request.method);assertEquals(0L,request.bodySize)
        assertEquals(1,server.requestCount);assertTrue(api.hasSavedSession())
    }
    @Test fun logoutOnlyRemovesTheSelectedOrigin()=runBlocking {
        savedSession();savedSession("https://another-hub.example");respond("{\"ok\":true}")
        api.logout();assertFalse(stored.has(api.origin));assertTrue(stored.has("https://another-hub.example"))
        assertEquals("/api/logout",server.takeRequest().path)
    }
    @Test fun explicitHomeHttpCookiePersistsAndReconnectsWithoutPassword()=runBlocking {
        val plain=MockWebServer().apply {start()}
        try {
            val origin="http://$HOME_LAN_HOST:${plain.port}"
            fun client()=HubApi(origin,vault) {b->
                // IP literals bypass DNS in OkHttp. A loopback-only fixture proxy keeps
                // the real URL/cookie policy without sending this test to the home LAN.
                b.proxy(java.net.Proxy(java.net.Proxy.Type.HTTP,java.net.InetSocketAddress("127.0.0.1",plain.port)))
            }
            plain.enqueue(MockResponse().setHeader("Set-Cookie","oxmobile-lan=lan-session; Max-Age=86400; Path=/; HttpOnly; SameSite=Strict").setBody("{}"))
            plain.enqueue(MockResponse().setBody("{\"id\":\"lan-id\",\"principalId\":\"owner\",\"csrf\":\"lan-csrf\"}"))
            client().connect("fixture-password")
            assertEquals("POST",plain.takeRequest().method);assertEquals("oxmobile-lan=lan-session",plain.takeRequest().getHeader("Cookie"))
            plain.enqueue(MockResponse().setBody("{\"id\":\"lan-id\",\"principalId\":\"owner\",\"csrf\":\"lan-csrf-2\"}"))
            val restored=client();assertEquals("lan-id",restored.connect().str("id"))
            val reconnect=plain.takeRequest();assertEquals("GET",reconnect.method);assertEquals("oxmobile-lan=lan-session",reconnect.getHeader("Cookie"));assertEquals("lan-csrf-2",restored.csrf)
            assertFalse(stored.toString().contains("fixture-password"));assertEquals(3,plain.requestCount)
        } finally {plain.shutdown()}
    }
    @Test fun httpsSessionIsNeverSilentlyDowngradedIntoHttp()=runBlocking {
        val origin="http://$HOME_LAN_HOST:8443"
        savedSession("https://$HOME_LAN_HOST:8443")
        val plain=HubApi(origin,vault)
        assertFalse(plain.hasSavedSession());assertTrue(runCatching {plain.connect()}.exceptionOrNull() is IllegalArgumentException)
        assertTrue(stored.has("https://$HOME_LAN_HOST:8443"));assertEquals(0,server.requestCount)
    }
    @Test fun cookiePolicyRejectsWrongHostScopeAndCookieTypes()=runBlocking {
        stored.put(api.origin,org.json.JSONArray(listOf(
            "__Host-oxmobile=domain-wide; Domain=localhost; Path=/; Secure; HttpOnly",
            "__Host-oxmobile=script-readable; Path=/; Secure",
            "oxmobile-lan=plain-lan; Path=/; HttpOnly",
            "unrelated=other; Path=/; Secure; HttpOnly"
        )))
        assertFalse(api.hasSavedSession());assertTrue(runCatching {api.connect()}.exceptionOrNull() is IllegalArgumentException)
        assertEquals(0,server.requestCount)
    }
}
