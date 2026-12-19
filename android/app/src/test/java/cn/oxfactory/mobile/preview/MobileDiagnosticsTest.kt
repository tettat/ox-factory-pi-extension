package cn.oxfactory.mobile.preview

import org.junit.Assert.*
import org.junit.Test
import java.net.UnknownHostException
import java.util.UUID

class MobileDiagnosticsTest {
    @Test fun outageSurvivesRestartAndAckDoesNotEraseNewFailures() {
        var now=1700000000000L;var writes=0
        val store=mutableMapOf<String,String>()
        fun instance()=MobileDiagnostics({store[it].orEmpty()},{k,v->store[k]=v;writes++},43){now}
        var d=instance()
        repeat(20){d.transition("account-A/pc","state",null,"cloud-https")}
        assertEquals(0,writes)
        repeat(10){now+=1000;d.transition("account-A/pc","state","DNS_FAILED","cloud-https")}
        assertEquals(1,writes)
        d=instance();now+=3000
        d.transition("account-A/pc","state",null,"cloud-https")
        val events=d.pending("account-A/pc").objects()
        assertEquals(listOf("DNS_FAILED","RECOVERED"),events.map{it.str("code")})
        assertEquals(12000,events.last().getInt("ms"))
        assertEquals(0,d.pending("account-B/pc").length())
        assertEquals(0,d.pending("account-A/other").length())
        val op=UUID.randomUUID().toString()
        d.issue("account-A/pc","send.receipt","FACTORY_UNAVAILABLE","cloud-https",503,2400,operation=op)
        d.acknowledge("account-A/pc",events.map{it.str("id")}.toSet())
        d=instance();assertEquals(op,d.pending("account-A/pc").getJSONObject(0).str("operation"))
        d.acknowledge("account-A/pc",events.map{it.str("id")}.toSet())
        assertEquals(1,d.pending("account-A/pc").length())
    }
    @Test fun cappedAndRedactedAndExpiryAndBatches() {
        var now=1700000000000L;val store=mutableMapOf<String,String>()
        val d=MobileDiagnostics({store[it].orEmpty()},{k,v->store[k]=v},43){now}
        repeat(155){now++;d.issue("s","send.submit","secret content","lan-http",operation="/sensitive/path")}
        val ids=mutableSetOf<String>()
        while(d.pending("s").length()>0) {
            val batch=d.pending("s").objects();assertTrue(batch.size<=16)
            batch.forEach{assertEquals("LOCAL_ERROR",it.str("code"));assertFalse(it.has("operation"));assertTrue(ids.add(it.str("id")))}
            d.acknowledge("s",batch.map{it.str("id")}.toSet())
        }
        assertEquals(128,ids.size);assertFalse(store.values.any{"sensitive" in it||"secret content" in it})
        d.issue("s","state","TIMEOUT","lan-fallback");now+=8*86400000L
        assertEquals(0,d.pending("s").length())
    }
    @Test fun layersAndPublicErrorNotExceptionText() {
        assertEquals("DNS_FAILED",diagnosticCode(UnknownHostException("private hostname")))
        assertEquals("FACTORY_UNAVAILABLE",diagnosticCode(HubFailure(503,"FACTORY_UNAVAILABLE")))
        assertEquals("HUB_ERROR",diagnosticCode(HubFailure(500,"https://private/path")))
        assertNull(diagnosticDeviceIssue(true,true,699))
        assertEquals("FACTORY_UNREACHABLE",diagnosticDeviceIssue(false,false,900))
        assertEquals("HEARTBEAT_STALE",diagnosticDeviceIssue(false,true,21000))
    }
}
