package cn.oxfactory.mobile.preview

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.time.ZoneId

class DeviceToolFailure(val code:String,val mayHaveExecuted:Boolean=false):Exception(code)
data class CalendarGrant(val enabled:Boolean=false,val read:Boolean=false,val write:Boolean=false,
    val calendars:Set<String> = emptySet(),val computers:Set<String> = emptySet())
interface CalendarBackend {
    fun calendars():JSONArray
    fun events(body:JSONObject,allowed:Set<String>):JSONObject
    fun create(body:JSONObject):JSONObject
}
interface DeviceOperationJournal { fun get(id:String):JSONObject?; fun put(id:String,record:JSONObject) }
internal fun toolCanonical(value:Any?):String = when(value) {
    null,JSONObject.NULL -> "null"
    is JSONObject -> value.keys().asSequence().toList().sorted().joinToString(",","{","}") {toolQuote(it)+":"+toolCanonical(value.get(it))}
    is JSONArray -> (0 until value.length()).joinToString(",","[","]") {toolCanonical(value.get(it))}
    is String -> toolQuote(value)
    is Number,is Boolean -> value.toString()
    else -> throw DeviceToolFailure("DEVICE_TOOL_PAYLOAD_INVALID")
}
// Match JSON.stringify across the Android and JVM org.json implementations,
// including </...>, Unicode separators and unpaired UTF-16 surrogates.
private fun toolQuote(text:String):String=buildString {
    append('"')
    text.forEachIndexed {index,c->when(c) {
        '"'->append("\\\"");'\\'->append("\\\\");'\b'->append("\\b");'\u000c'->append("\\f");'\n'->append("\\n");'\r'->append("\\r");'\t'->append("\\t")
        else->if(c.code<32 || c.isHighSurrogate() && (index+1>=text.length || !text[index+1].isLowSurrogate()) || c.isLowSurrogate() && (index==0 || !text[index-1].isHighSurrogate()))append("\\u"+c.code.toString(16).padStart(4,'0')) else append(c)
    }}
    append('"')
}
internal fun toolHash(value:Any?):String = MessageDigest.getInstance("SHA-256").digest(toolCanonical(value).toByteArray(Charsets.UTF_8)).joinToString("") {"%02x".format(it)}
private fun invalid(code:String):Nothing=throw DeviceToolFailure(code)
private fun exactFields(o:JSONObject,allowed:Set<String>) {if(o.keys().asSequence().any {it !in allowed})invalid("DEVICE_TOOL_PAYLOAD_INVALID")}
private fun toolTime(o:JSONObject,key:String):Long {
    val n=o.opt(key); if(n !is Number || n.toDouble()!=n.toLong().toDouble() || n.toLong() !in 946684800000L..4133980800000L)invalid("CALENDAR_RANGE_INVALID")
    return n.toLong()
}
internal fun validateCalendarBody(action:String,b:JSONObject) {
    val common=setOf("start","end")
    when(action) {
        "calendar.list" -> {exactFields(b,emptySet());return}
        "calendar.events" -> exactFields(b,common+setOf("calendarIds","limit"))
        "calendar.create" -> exactFields(b,common+setOf("calendarId","title","timeZone","allDay","description","location","reminderMinutes"))
        else -> invalid("DEVICE_TOOL_UNSUPPORTED")
    }
    val start=toolTime(b,"start");val end=toolTime(b,"end")
    if(end<=start || end-start>31L*86400000)invalid("CALENDAR_RANGE_INVALID")
    if(action=="calendar.events") {
        val limit=b.opt("limit") ?: 50
        if(limit !is Number || limit.toDouble()!=limit.toInt().toDouble() || limit.toInt() !in 1..100)invalid("CALENDAR_LIMIT_INVALID")
        if(b.has("calendarIds")) {
            val ids=b.optJSONArray("calendarIds") ?: invalid("CALENDAR_SCOPE_INVALID")
            if(ids.length() !in 1..20 || (0 until ids.length()).any {ids.opt(it) !is String || !ids.getString(it).matches(Regex("[1-9][0-9]{0,17}"))})invalid("CALENDAR_SCOPE_INVALID")
        }
    } else {
        if(!b.optString("calendarId").matches(Regex("[1-9][0-9]{0,17}")))invalid("CALENDAR_SCOPE_INVALID")
        for((key,max) in mapOf("title" to 200,"description" to 4000,"location" to 500,"timeZone" to 80)) {
            val v=b.opt(key) ?: if(key in setOf("description","location")) "" else invalid("DEVICE_TOOL_PAYLOAD_INVALID")
            if(v !is String || v.length>max || '\u0000' in v || key in setOf("title","timeZone") && v.isBlank())invalid("DEVICE_TOOL_PAYLOAD_INVALID")
        }
        try {ZoneId.of(b.getString("timeZone"))}catch(_:Exception){invalid("CALENDAR_TIMEZONE_INVALID")}
        if(b.has("allDay") && b.opt("allDay") !is Boolean)invalid("CALENDAR_ALL_DAY_INVALID")
        if(b.optBoolean("allDay") && (b.getString("timeZone")!="UTC" || start%86400000L!=0L || end%86400000L!=0L))invalid("CALENDAR_ALL_DAY_INVALID")
        if(b.has("reminderMinutes")) {val n=b.opt("reminderMinutes");if(n !is Number || n.toDouble()!=n.toInt().toDouble() || n.toInt() !in 0..10080)invalid("CALENDAR_REMINDER_INVALID")}
    }
}

/** Reserve before calling the platform. A process crash between provider insert
 * and journal commit is UNCERTAIN, never a second insert. No implicit retries. */
class CalendarToolExecutor(private val backend:CalendarBackend,private val journal:DeviceOperationJournal,
    private val hasRead:()->Boolean,private val hasWrite:()->Boolean,private val now:()->Long=System::currentTimeMillis) {
    @Synchronized fun execute(command:JSONObject,phoneId:String,grant:CalendarGrant):JSONObject {
        val result=JSONObject().put("operationId",command.optString("operationId")).put("deliveryToken",command.optString("deliveryToken")).put("digest",command.optString("digest"))
        var reserved=false
        try {
            val op=command.optString("operationId");val action=command.optString("action");val body=command.optJSONObject("body") ?: invalid("DEVICE_TOOL_PAYLOAD_INVALID")
            if(!op.matches(Regex("[A-Za-z0-9_-]{8,100}")) || command.optString("deviceId")!=phoneId || command.optString("sourceDeviceId") !in grant.computers)invalid("DEVICE_TOOL_DENIED")
            if(!grant.enabled || !grant.read || !hasRead() || grant.calendars.isEmpty())invalid("CALENDAR_PERMISSION_DENIED")
            if(action=="calendar.create" && (!grant.write || !hasWrite()))invalid("CALENDAR_WRITE_DENIED")
            validateCalendarBody(action,body)
            if(action=="calendar.create" && body.getString("calendarId") !in grant.calendars)invalid("CALENDAR_SCOPE_DENIED")
            if(action=="calendar.events" && body.has("calendarIds") && (0 until body.getJSONArray("calendarIds").length()).any {body.getJSONArray("calendarIds").getString(it) !in grant.calendars})invalid("CALENDAR_SCOPE_DENIED")
            val created=command.getLong("createdAt");val expires=command.getLong("expiresAt")
            if(created>now()+30000 || expires<=now() || expires>created+120000 || now()-created>120000)invalid("DEVICE_TOOL_EXPIRED")
            val digest=toolHash(JSONArray().put(command.getString("sourceDeviceId")).put(phoneId).put(action).put(body).put(created))
            if(digest!=command.getString("digest"))invalid("DEVICE_TOOL_DIGEST_MISMATCH")
            val previous=journal.get(op)
            if(previous!=null) {
                if(previous.optString("digest")!=digest)invalid("IDEMPOTENCY_CONFLICT")
                val cached=previous.optJSONObject("result")
                if(cached!=null)return cached
                throw DeviceToolFailure("DEVICE_TOOL_UNCERTAIN",action=="calendar.create")
            }
            journal.put(op,JSONObject().put("digest",digest).put("createdAt",created).put("action",action));reserved=true
            val data=when(action) {
                "calendar.list" -> JSONObject().put("calendars",JSONArray().apply {
                    val rows=backend.calendars();for(i in 0 until rows.length()) {val row=rows.getJSONObject(i);if(row.getString("id") in grant.calendars)put(JSONObject(row.toString()).put("canWrite",grant.write && hasWrite() && row.optBoolean("canWrite")))}
                })
                "calendar.events" -> backend.events(body,grant.calendars)
                else -> backend.create(body)
            }
            result.put("ok",true).put("data",data)
            journal.put(op,JSONObject().put("digest",digest).put("createdAt",created).put("action",action).put("result",result))
        } catch(e:Exception) {
            val uncertain=(e as? DeviceToolFailure)?.mayHaveExecuted==true || reserved && command.optString("action")=="calendar.create"
            result.put("ok",false).put("error",when(e) {is DeviceToolFailure->e.code;is SecurityException->"CALENDAR_PERMISSION_DENIED";else->"CALENDAR_OPERATION_FAILED"}).put("mayHaveExecuted",uncertain)
            if(reserved)runCatching {journal.put(command.getString("operationId"),JSONObject().put("digest",command.getString("digest")).put("createdAt",command.getLong("createdAt")).put("action",command.getString("action")).put("result",result))}
        }
        return result
    }
}
