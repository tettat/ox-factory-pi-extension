package cn.oxfactory.mobile.preview

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class DeviceCalendarTest {
    private val now=1793664000000L
    private class Journal:DeviceOperationJournal {
        val records=mutableMapOf<String,JSONObject>()
        override fun get(id:String)=records[id]?.let {JSONObject(it.toString())}
        override fun put(id:String,record:JSONObject){records[id]=JSONObject(record.toString())}
    }
    private class Backend:CalendarBackend {
        var writes=0;var reads=0;var crash=false
        override fun calendars()=JSONArray().put(JSONObject().put("id","1").put("name","Private test").put("canWrite",true)).put(JSONObject().put("id","2").put("name","Excluded"))
        override fun events(body:JSONObject,allowed:Set<String>):JSONObject {reads++;return JSONObject().put("events",JSONArray())}
        override fun create(body:JSONObject):JSONObject {writes++;if(crash)throw RuntimeException("simulated provider uncertainty");return JSONObject().put("eventId","42")}
    }
    private fun body()=JSONObject().put("calendarId","1").put("title","牛马工厂测试日程").put("start",now+3600000).put("end",now+7200000).put("timeZone","Asia/Shanghai").put("allDay",false)
    private fun command(action:String="calendar.create",body:JSONObject=body()):JSONObject {
        val digest=toolHash(JSONArray().put("factory_test").put("phone_test").put(action).put(body).put(now))
        return JSONObject().put("operationId","operation_test").put("deviceId","phone_test").put("sourceDeviceId","factory_test").put("action",action).put("body",body)
            .put("createdAt",now).put("expiresAt",now+120000).put("digest",digest).put("deliveryToken","receipt_test")
    }
    private val grant=CalendarGrant(true,true,true,setOf("1"),setOf("factory_test"))
    @Test fun createIsDurablyIdempotentAcrossExecutors() {
        val b=Backend();val j=Journal();val c=command()
        repeat(2){assertTrue(CalendarToolExecutor(b,j,{true},{true},{now}).execute(c,"phone_test",grant).getBoolean("ok"))}
        assertEquals(1,b.writes)
    }
    @Test fun defaultOffAndSeparateWriteAndOperatingSystemGates() {
        val b=Backend();val j=Journal();val executor=CalendarToolExecutor(b,j,{true},{true},{now})
        for(g in listOf(CalendarGrant(),grant.copy(enabled=false),grant.copy(write=false),grant.copy(calendars=setOf("2")),grant.copy(computers=setOf("other_pc"))))assertFalse(executor.execute(command(),"phone_test",g).getBoolean("ok"))
        assertFalse(CalendarToolExecutor(b,j,{true},{false},{now}).execute(command(),"phone_test",grant).getBoolean("ok"));assertEquals(0,b.writes)
    }
    @Test fun cachedReceiptDoesNotBypassRevocation() {
        val b=Backend();val j=Journal();var allowed=true;val e=CalendarToolExecutor(b,j,{allowed},{allowed},{now})
        assertTrue(e.execute(command(),"phone_test",grant).getBoolean("ok"));allowed=false
        assertFalse(e.execute(command(),"phone_test",grant).getBoolean("ok"));assertEquals(1,b.writes)
    }
    @Test fun crashReservationNeverWritesAgain() {
        val b=Backend();val j=Journal();val c=command();j.put(c.getString("operationId"),JSONObject().put("digest",c.getString("digest")))
        val r=CalendarToolExecutor(b,j,{true},{true},{now}).execute(c,"phone_test",grant)
        assertEquals("DEVICE_TOOL_UNCERTAIN",r.getString("error"));assertTrue(r.getBoolean("mayHaveExecuted"));assertEquals(0,b.writes)
    }
    @Test fun providerUncertaintyNeverRetriesMutation() {
        val b=Backend().apply {crash=true};val j=Journal()
        repeat(2){val r=CalendarToolExecutor(b,j,{true},{true},{now}).execute(command(),"phone_test",grant);assertFalse(r.getBoolean("ok"));assertTrue(r.getBoolean("mayHaveExecuted"))}
        assertEquals(1,b.writes)
    }
    @Test fun digestAndExpiryAndTargetAreCheckedBeforeMutation() {
        val b=Backend();val e=CalendarToolExecutor(b,Journal(),{true},{true},{now})
        for(c in listOf(command().put("digest","bad"),command().put("expiresAt",now),command().put("deviceId","other_phone"),command().put("createdAt",now+60000)))assertFalse(e.execute(c,"phone_test",grant).getBoolean("ok"))
        assertEquals(0,b.writes)
    }
    @Test fun changedPayloadWithSameOperationCannotInsertAgain() {
        val b=Backend();val e=CalendarToolExecutor(b,Journal(),{true},{true},{now})
        assertTrue(e.execute(command(),"phone_test",grant).getBoolean("ok"))
        assertEquals("IDEMPOTENCY_CONFLICT",e.execute(command(body=body().put("title","different")),"phone_test",grant).getString("error"));assertEquals(1,b.writes)
    }
    @Test fun readCalendarScopeAndWriteMetadataAreMinimized() {
        val e=CalendarToolExecutor(Backend(),Journal(),{true},{true},{now})
        val rows=e.execute(command("calendar.list",JSONObject()),"phone_test",grant.copy(write=false)).getJSONObject("data").getJSONArray("calendars")
        assertEquals(1,rows.length());assertEquals("1",rows.getJSONObject(0).getString("id"));assertFalse(rows.getJSONObject(0).getBoolean("canWrite"))
    }
    @Test fun readRangeAndLimitAndForeignCalendarsAreRejected() {
        val b=Backend();val e=CalendarToolExecutor(b,Journal(),{true},{true},{now})
        for(value in listOf(JSONObject().put("start",now).put("end",now+32L*86400000),JSONObject().put("start",now).put("end",now+1000).put("limit",101),JSONObject().put("start",now).put("end",now+1000).put("calendarIds",JSONArray().put("2"))))assertFalse(e.execute(command("calendar.events",value),"phone_test",grant).getBoolean("ok"))
        assertEquals(0,b.reads)
    }
    @Test fun allDayRequiresUtcMidnightExclusiveEnd() {
        val start=now/86400000*86400000;val good=body().put("start",start).put("end",start+86400000).put("allDay",true).put("timeZone","UTC")
        validateCalendarBody("calendar.create",good)
        for(value in listOf(JSONObject(good.toString()).put("timeZone","Asia/Shanghai"),JSONObject(good.toString()).put("end",start),JSONObject(good.toString()).put("start",start+1))) {
            try {validateCalendarBody("calendar.create",value);fail("invalid event accepted")}catch(_:DeviceToolFailure){}
        }
    }
    @Test fun canonicalHashIsStableRegardlessOfObjectKeyOrder() {
        assertEquals(toolHash(JSONObject("{\"b\":2,\"a\":1}")),toolHash(JSONObject("{\"a\":1,\"b\":2}")))
        assertEquals("{\"a\":[true,\"中文\"],\"b\":2}",toolCanonical(JSONObject().put("b",2).put("a",JSONArray().put(true).put("中文"))))
    }
    @Test fun canonicalDigestMatchesHubForUnicodeAndSlashEscapes() {
        val sample=JSONObject().put("title","中文</script>\u2028😀").put("start",1793664000000L).put("allDay",false)
        assertEquals("f5716e50a700dcb9ff1d4e41f8cb6a46a283839f43101e50a60872d872091486",toolHash(sample))
    }
}
