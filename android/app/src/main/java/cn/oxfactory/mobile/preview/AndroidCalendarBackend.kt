package cn.oxfactory.mobile.preview

import android.content.ContentProviderOperation
import android.content.ContentUris
import android.content.Context
import android.content.ContentValues
import android.provider.CalendarContract
import android.provider.CalendarContract.Calendars as C
import android.provider.CalendarContract.Instances as I
import android.provider.CalendarContract.Events as E
import android.provider.CalendarContract.Reminders as R
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

class AndroidCalendarBackend(context:Context):CalendarBackend {
    private val resolver=context.applicationContext.contentResolver
    override fun calendars():JSONArray {
        val result=JSONArray()
        resolver.query(C.CONTENT_URI,arrayOf(C._ID,C.CALENDAR_DISPLAY_NAME,C.CALENDAR_COLOR,C.CALENDAR_ACCESS_LEVEL),null,null,C.CALENDAR_DISPLAY_NAME+" ASC")?.use {rows->
            while(rows.moveToNext() && result.length()<100)result.put(JSONObject().put("id",rows.getLong(0).toString()).put("name",rows.getString(1).orEmpty().take(200)).put("color",rows.getInt(2)).put("canWrite",rows.getInt(3)>=C.CAL_ACCESS_CONTRIBUTOR))
        } ?: throw DeviceToolFailure("CALENDAR_UNAVAILABLE")
        return result
    }
    override fun events(body:JSONObject,allowed:Set<String>):JSONObject {
        val requested=body.optJSONArray("calendarIds")?.let {a->(0 until a.length()).map {a.getString(it)}.toSet()} ?: allowed
        val selected=requested.intersect(allowed);if(selected.isEmpty())throw DeviceToolFailure("CALENDAR_SCOPE_DENIED")
        val uri=I.CONTENT_URI.buildUpon().also {ContentUris.appendId(it,body.getLong("start"));ContentUris.appendId(it,body.getLong("end"))}.build()
        val rows=JSONArray();val limit=body.optInt("limit",50);var truncated=false;var encodedSize=0
        resolver.query(uri,arrayOf(I.EVENT_ID,I.CALENDAR_ID,I.TITLE,I.BEGIN,I.END,I.ALL_DAY,I.EVENT_TIMEZONE,I.EVENT_LOCATION,I.DESCRIPTION),
            I.CALENDAR_ID+" IN ("+selected.joinToString(",") {"?"}+")",selected.toTypedArray(),I.BEGIN+" ASC, "+I.EVENT_ID+" ASC")?.use {cursor->
            while(cursor.moveToNext()) {
                if(rows.length()>=limit){truncated=true;break}
                val row=JSONObject().put("id",cursor.getLong(0).toString()).put("calendarId",cursor.getLong(1).toString()).put("title",cursor.getString(2).orEmpty().take(200))
                    .put("start",cursor.getLong(3)).put("end",cursor.getLong(4)).put("allDay",cursor.getInt(5)!=0).put("timeZone",cursor.getString(6).orEmpty())
                    .put("location",cursor.getString(7).orEmpty().take(500)).put("description",cursor.getString(8).orEmpty().take(1500))
                encodedSize+=row.toString().length+1
                if(encodedSize>200000){truncated=true;break}
                rows.put(row)
            }
        } ?: throw DeviceToolFailure("CALENDAR_UNAVAILABLE")
        return JSONObject().put("events",rows).put("truncated",truncated)
    }
    override fun create(body:JSONObject):JSONObject {
        val calendarId=body.getString("calendarId");val calendars=calendars();val calendar=(0 until calendars.length()).map {calendars.getJSONObject(it)}.firstOrNull {it.getString("id")==calendarId}
            ?: throw DeviceToolFailure("CALENDAR_NOT_FOUND")
        if(!calendar.getBoolean("canWrite"))throw DeviceToolFailure("CALENDAR_READ_ONLY")
        
        val values=ContentValues().apply {
            put(E.CALENDAR_ID,calendarId.toLong());put(E.TITLE,body.getString("title"));put(E.DTSTART,body.getLong("start"));put(E.DTEND,body.getLong("end"))
            put(E.EVENT_TIMEZONE,body.getString("timeZone"));put(E.ALL_DAY,if(body.optBoolean("allDay"))1 else 0)
            put(E.DESCRIPTION,body.optString("description"));put(E.EVENT_LOCATION,body.optString("location"))
        }
        val operations=arrayListOf(ContentProviderOperation.newInsert(E.CONTENT_URI).withValues(values).build())
        if(body.has("reminderMinutes")) {
            
            operations.add(ContentProviderOperation.newInsert(R.CONTENT_URI).withValueBackReference(R.EVENT_ID,0).withValue(R.MINUTES,body.getInt("reminderMinutes")).withValue(R.METHOD,R.METHOD_ALERT).build())
        }
        val result=resolver.applyBatch(CalendarContract.AUTHORITY,operations)
        val uri=result.firstOrNull()?.uri ?: throw DeviceToolFailure("CALENDAR_OPERATION_UNCERTAIN",true)
        val eventId=ContentUris.parseId(uri)
        if(eventId<=0)throw DeviceToolFailure("CALENDAR_OPERATION_UNCERTAIN",true)
        return JSONObject().put("eventId",eventId.toString()).put("calendarId",calendarId).put("start",body.getLong("start")).put("end",body.getLong("end"))
    }
}

/** Private, no-backup receipt ledger. Corruption fails closed; it never resets
 * silently and repeats an insert. Calendar read data is scrubbed after 2 min. */
class FileDeviceOperationJournal(context:Context,scope:String,private val now:()->Long=System::currentTimeMillis):DeviceOperationJournal {
    private val file=AtomicFile(File(context.noBackupFilesDir,"device-operations-${toolHash(scope)}.json"))
    private fun read():JSONObject = if(file.baseFile.exists())JSONObject(String(file.readFully(),Charsets.UTF_8)) else JSONObject()
    @Synchronized fun pending():JSONArray {
        val all=read();val out=JSONArray();var changed=false
        for(key in all.keys().asSequence().toList()) {
            val row=all.getJSONObject(key)
            if(now()-row.optLong("createdAt")>120000 && row.optString("action")!="calendar.create" && row.has("result")){row.remove("result");changed=true}
            if(!row.optBoolean("acknowledged") && row.optJSONObject("result")!=null && out.length()<10)out.put(row.getJSONObject("result"))
        }
        if(changed)write(all)
        return out
    }
    @Synchronized fun acknowledge(ids:JSONArray) {
        val all=read();for(i in 0 until ids.length())all.optJSONObject(ids.getString(i))?.let {row->row.put("acknowledged",true);if(row.optString("action")!="calendar.create")row.remove("result")};write(all)
    }
    @Synchronized override fun get(id:String):JSONObject? = read().optJSONObject(id)?.let {row->
        if(row.optString("action")!="calendar.create" && now()-row.optLong("createdAt")>120000)JSONObject(row.toString()).apply {remove("result")} else row
    }
    @Synchronized override fun put(id:String,record:JSONObject) {
        val all=read();for(key in all.keys().asSequence().toList()) {
            val old=all.getJSONObject(key);val age=now()-old.optLong("createdAt")
            if(age>7*86400000L)all.remove(key) else if(age>120000 && old.optString("action")!="calendar.create")old.remove("result")
        }
        if(!all.has(id)&&all.length()>=2000)throw DeviceToolFailure("DEVICE_TOOL_JOURNAL_FULL")
        all.put(id,record);write(all)
    }
    private fun write(all:JSONObject) {
        val stream=file.startWrite()
        try {stream.write(all.toString().toByteArray(Charsets.UTF_8));file.finishWrite(stream)}catch(e:Exception){file.failWrite(stream);throw e}
    }
}
