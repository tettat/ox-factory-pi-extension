package cn.oxfactory.mobile.preview

import android.Manifest
import android.content.ContentUris
import android.content.ContentValues
import android.os.Build
import android.provider.CalendarContract
import android.provider.CalendarContract.Calendars as C
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class CalendarProviderTest {
    @Test fun isolatedSystemCalendarReadCreateReplayAndScope() {
        assumeTrue("Synthetic provider test is emulator-only",Build.HARDWARE in listOf("ranchu","goldfish"))
        val instrumentation=InstrumentationRegistry.getInstrumentation();val context=instrumentation.targetContext
        val ui=instrumentation.uiAutomation
        // Emulator-only runtime grants also enable Calendar AppOps. Adopting
        // shell permissions alone can make the provider return a dummy /0 URI.
        ui.grantRuntimePermission(context.packageName,Manifest.permission.READ_CALENDAR)
        ui.grantRuntimePermission(context.packageName,Manifest.permission.WRITE_CALENDAR)
        val name="ox-calendar-qa-${UUID.randomUUID()}"
        val sync=C.CONTENT_URI.buildUpon().appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER,"true").appendQueryParameter(C.ACCOUNT_NAME,name).appendQueryParameter(C.ACCOUNT_TYPE,"LOCAL").build()
        var calendarId:Long?=null
        var failure:Throwable?=null
        try {
            val uri=context.contentResolver.insert(sync,ContentValues().apply {
                put(C.ACCOUNT_NAME,name);put(C.ACCOUNT_TYPE,"LOCAL");put(C.NAME,name);put(C.CALENDAR_DISPLAY_NAME,"牛马工厂合成测试日历")
                put(C.CALENDAR_COLOR,0xff315a78.toInt());put(C.CALENDAR_ACCESS_LEVEL,C.CAL_ACCESS_OWNER);put(C.OWNER_ACCOUNT,name);put(C.VISIBLE,1);put(C.SYNC_EVENTS,1)
            }) ?: error("Synthetic calendar provider unavailable")
            calendarId=ContentUris.parseId(uri);assertTrue("Real synthetic calendar inserted",calendarId>0);val calendar=calendarId.toString();val now=System.currentTimeMillis()
            val backend=AndroidCalendarBackend(context);val journal=FileDeviceOperationJournal(context,name)
            val body=JSONObject().put("calendarId",calendar).put("title","牛马工厂测试：不操作个人日历").put("start",now+3600000).put("end",now+7200000).put("timeZone","Asia/Shanghai").put("allDay",false)
            fun command(id:String,action:String,b:JSONObject)=JSONObject().put("operationId",id).put("deviceId","phone_provider").put("sourceDeviceId","factory_provider").put("action",action).put("body",b)
                .put("createdAt",now).put("expiresAt",now+120000).put("deliveryToken","test_receipt").put("digest",toolHash(JSONArray().put("factory_provider").put("phone_provider").put(action).put(b).put(now)))
            val grant=CalendarGrant(true,true,true,setOf(calendar),setOf("factory_provider"));val create=command("create_${UUID.randomUUID()}","calendar.create",body)
            val first=CalendarToolExecutor(backend,journal,{true},{true}).execute(create,"phone_provider",grant)
            assertTrue(first.toString(),first.getBoolean("ok"))
            val replay=CalendarToolExecutor(backend,FileDeviceOperationJournal(context,name),{true},{true}).execute(create,"phone_provider",grant)
            assertEquals(first.getJSONObject("data").getString("eventId"),replay.getJSONObject("data").getString("eventId"))
            val query=JSONObject().put("start",now).put("end",now+86400000).put("limit",10)
            val events=CalendarToolExecutor(backend,journal,{true},{true}).execute(command("read_${UUID.randomUUID()}","calendar.events",query),"phone_provider",grant)
            assertTrue(events.toString(),events.getBoolean("ok"));val rows=events.getJSONObject("data").getJSONArray("events")
            assertEquals(1,rows.length());assertEquals(body.getString("title"),rows.getJSONObject(0).getString("title"));assertEquals(calendar,rows.getJSONObject(0).getString("calendarId"))
            assertFalse(CalendarToolExecutor(backend,journal,{true},{false}).execute(create,"phone_provider",grant).getBoolean("ok"))
        } catch(t:Throwable) {failure=t;throw t} finally {
            try {
                calendarId?.let {id->
                    context.contentResolver.delete(ContentUris.withAppendedId(sync,id),null,null)
                    val remains=context.contentResolver.query(C.CONTENT_URI,arrayOf(C._ID),C._ID+"=?",arrayOf(id.toString()),null)?.use {it.count} ?: 0
                    if(remains!=0) {val cleanup=AssertionError("Synthetic calendar cleanup left $remains rows");if(failure!=null)failure.addSuppressed(cleanup) else throw cleanup}
                }
            } finally {ui.dropShellPermissionIdentity()}
        }
    }
}
