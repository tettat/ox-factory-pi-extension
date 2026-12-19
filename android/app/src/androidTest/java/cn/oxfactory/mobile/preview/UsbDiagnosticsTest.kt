package cn.oxfactory.mobile.preview

import android.os.Build
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.*
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.net.InetSocketAddress
import java.net.Proxy
import java.util.UUID

/** Run on the named USB test handset, in a separate application ID. Only the
 * test client's local proxy uses adb reverse. Do not switch Wi-Fi or the user's app. */
class UsbDiagnosticsTest {
    @Test fun defaultSteerAndOfflineEvidenceAreDeliveredAfterRecovery()=runBlocking {
        val ctx=InstrumentationRegistry.getInstrumentation().targetContext
        check(ctx.packageName.endsWith(".healthqa") && Build.MODEL=="22011211C")
        val port=18783;val logical="http://$HOME_LAN_HOST:$port"
        val http=OkHttpClient()
        fun qa(path:String):JSONObject=http.newCall(Request.Builder().url("http://127.0.0.1:$port/__qa/$path").build()).execute().use {
            check(it.isSuccessful);JSONObject(it.body!!.string())
        }
        fun repo()=HubRepository(ctx){origin,v,rt->HubApi(origin,v,rt){builder->
            builder.proxy(Proxy(Proxy.Type.HTTP,InetSocketAddress("127.0.0.1",port)))
        }}
        suspend fun until(msg:String,predicate:()->Boolean){repeat(180){if(predicate())return;delay(350)};throw AssertionError(msg)}
        (ctx.applicationContext as OxApplication).repository.scope.cancel()
        val bootstrap=qa("bootstrap");val first=repo();var second:HubRepository?=null
        try {
            val ok=CompletableDeferred<Boolean>();first.login(logical,bootstrap.getString("code")){ok.complete(it)}
            assertTrue("fixture pairing",withTimeout(25000){ok.await()})
            until("paired device online"){first.state.value.writable}
            assertTrue(first.send("usb-fixture","synthetic fixture only"))
            until("terminal failed receipt"){first.state.value.deliveries.any{it.phase in setOf("failed","uncertain")}}
            val id=first.state.value.deliveries.first().id; UUID.fromString(id)
            val a=first.state.value.account;val device=first.state.value.selected
            val key=conversationScope(a,device,"client-diagnostics")
            val local=LocalStore(ctx)
            fun pending()=MobileDiagnostics({local.get(it)},{k,v->local.put(k,v)},43).pending(key).objects()
            suspend fun checkGate(gate:String, observed:()->Boolean) {
                qa(gate);repeat(8){first.refresh().join();if(observed())return;delay(150)}
                fail("fixture condition not recorded: $gate")
            }
            try {
                checkGate("heartbeat"){!first.state.value.device!!.online && pending().any{it.str("code")=="HEARTBEAT_STALE"}}
                checkGate("offline"){pending().any{it.str("stage")=="state" && it.str("code")=="FIXTURE_OFFLINE"}}
                checkGate("drop"){pending().any{it.str("stage")=="state" && it.optInt("http")==0 && it.str("code") in setOf("IO_ERROR","CONNECTION_CLOSED","SOCKET_ERROR","CONNECT_FAILED","NETWORK_TIMEOUT")}}
                assertTrue("saved failed send with original ID",pending().any{it.str("operation")==id && it.str("code")=="FACTORY_UNAVAILABLE"})
            } finally {local.close()}
            first.scope.cancel();first.deviceToolApi().close()
            val recovered=repo();second=recovered;qa("online")
            recovered.visible(true);recovered.refresh().join()
            until("PC received original events after reopening"){
                val s=qa("result")
                s.optBoolean("sendFault") && s.optBoolean("stateFault") && s.optBoolean("socketFault") && s.optBoolean("stateRecovered") && s.optInt("tcpDrops")>0
            }
            val s=qa("result");assertEquals("steer",s.getString("mode"));assertEquals(1,s.getInt("sendAttempts"))
            assertTrue(s.optBoolean("correlated"));assertTrue(s.optBoolean("unique"))
            until("local batch acknowledged by PC"){
                val db=LocalStore(ctx);try {MobileDiagnostics({db.get(it)},{k,v->db.put(k,v)},43).pending(key).objects().none{it.str("operation")==id}}finally {db.close()}
            }
        } finally {first.scope.cancel();second?.scope?.cancel();second?.deviceToolApi()?.close();http.connectionPool.evictAll()}
    }
}
