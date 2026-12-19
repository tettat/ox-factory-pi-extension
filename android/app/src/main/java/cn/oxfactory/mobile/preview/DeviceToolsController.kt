package cn.oxfactory.mobile.preview

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.channels.Channel
import org.json.JSONArray
import org.json.JSONObject
import cn.oxfactory.phonecontrol.ControlContract

data class DeviceToolChoice(val id:String,val name:String,val writable:Boolean=false)
data class DeviceToolsUi(val ready:Boolean=false,val available:Boolean=false,val busy:Boolean=false,val running:Boolean=false,
    val deviceId:String="",val computers:List<DeviceToolChoice> = emptyList(),val calendars:List<DeviceToolChoice> = emptyList(),
    val grant:CalendarGrant=CalendarGrant(),val error:String="")

class DeviceToolsController(private val context:Context,private val repository:HubRepository,private val control:PhoneControlController) {
    private val scope=CoroutineScope(SupervisorJob()+Dispatchers.Main.immediate)
    private val mutex=Mutex();private val prefs=context.getSharedPreferences("device-tools-v1",Context.MODE_PRIVATE)
    private val mutable=MutableStateFlow(DeviceToolsUi());val state=mutable.asStateFlow()
    private var bound="";private var api:HubApi?=null;private var revision=0L
    private var transportBlocked=false
    private val controlSyncWake=Channel<Unit>(Channel.CONFLATED)
    private var refreshRetry:Job?=null
    private val backend=AndroidCalendarBackend(context)
    fun permission(name:String)=ContextCompat.checkSelfPermission(context,name)==PackageManager.PERMISSION_GRANTED
    init {
        scope.launch {repository.state.map {Triple(it.authenticated,"${it.endpoint}|${it.realtimeEnabled}",it.sessionId)}.distinctUntilChanged().collectLatest { (authenticated,_,session)->
            revision++;transportBlocked=false;refreshRetry?.cancel();context.stopService(Intent(context,DeviceToolsService::class.java))
            if(!authenticated || session.isBlank()) {bound="";api=null;control.bind("");mutable.value=DeviceToolsUi();return@collectLatest}
            val a=repository.deviceToolApi();bound="${a.origin}|$session";api=a
            control.bind(bound)
            mutable.value=DeviceToolsUi(grant=readGrant(bound));refresh()
        }}
        scope.launch {combine(control.client.state.map {it.phase}.distinctUntilChanged(),control.computers){phase,computers->phase to computers}.collect {syncControlConfig()}}
        scope.launch {
            for(wake in controlSyncWake){
                var backoff=1000L
                while(isActive&&!pushControlConfig()){
                    withTimeoutOrNull(backoff){controlSyncWake.receive()}
                    backoff=(backoff*2).coerceAtMost(30000)
                }
            }
        }
    }
    private fun controlEnabled()=control.ready()&&control.remoteReady.value&&control.computers.value.isNotEmpty()
    private fun anyEnabled()=!transportBlocked&&(mutable.value.grant.enabled||controlEnabled())
    fun syncControlConfig(){controlSyncWake.trySend(Unit)}
    private suspend fun pushControlConfig():Boolean=mutex.withLock {
        val a=api ?: return@withLock true;val expected=bound
        if(!mutable.value.available||transportBlocked)return@withLock true
        val config=control.remoteConfig().toString()
        var success=false
        try {a.request("/api/device-tools/control-config",JSONObject(config));if(expected==bound&&config==control.remoteConfig().toString()){control.markRemote(JSONObject(config).getBoolean("enabled"));success=true}}
        catch(e:CancellationException){throw e}
        catch(e:Exception){if(expected==bound){control.markRemote(false);if(e is HubFailure&&e.status in listOf(401,403,404)){transportBlocked=true;mutable.update{it.copy(error="工厂连接需要重新确认")}}}}
        if(expected==bound)onVisible()
        success||expected!=bound||transportBlocked
    }
    private fun readGrant(key:String):CalendarGrant=runCatching {
        val v=JSONObject(prefs.getString("grant:$key","{}")!!)
        CalendarGrant(v.optBoolean("enabled"),v.optBoolean("read"),v.optBoolean("write"),v.arr("calendars").strings().toSet(),v.arr("computers").strings().toSet())
    }.getOrDefault(CalendarGrant())
    private fun JSONArray.strings()=(0 until length()).map {getString(it)}
    private fun persist(grant:CalendarGrant) {
        val v=JSONObject().put("enabled",grant.enabled).put("read",grant.read).put("write",grant.write).put("calendars",JSONArray(grant.calendars.toList())).put("computers",JSONArray(grant.computers.toList()))
        check(prefs.edit().putString("grant:$bound",v.toString()).commit())
    }
    private fun config(g:CalendarGrant)=JSONObject().put("enabled",g.enabled).put("allowRead",g.read).put("allowWrite",g.write).put("allowedDeviceIds",JSONArray(g.computers.toList()))
    fun refresh() {scope.launch {mutex.withLock {
        val a=api ?: return@withLock;val expected=bound;mutable.update {it.copy(busy=true,error="")}
        try {
            val registration=a.request("/api/device-tools/register",JSONObject().put("name",Build.MODEL.take(80)))
            val status=a.request("/api/device-tools/status")
            if(expected!=bound)return@withLock
            val computers=status.arr("computers").objects().map {DeviceToolChoice(it.str("id"),it.str("name"))}
            transportBlocked=false
            mutable.update {it.copy(ready=true,available=true,deviceId=registration.obj("device").str("id"),computers=computers)}
            // The paired Hub is reachable independently of CalendarProvider.
            // An OEM provider failure must not disable the connection switch
            // or be mislabeled as a network/authentication error.
            try {loadCalendarsNow()}
            catch(e:CancellationException){throw e}
            catch(e:Exception){android.util.Log.w("OxDeviceTools","catalog:"+e.javaClass.simpleName);if(expected==bound)mutable.update {it.copy(error="无法读取系统日历")}}
        } catch(e:CancellationException){throw e} catch(e:Exception) {
            // Diagnostic codes only: never log cookies, credentials or calendar data.
            android.util.Log.w("OxDeviceTools","refresh:"+e.javaClass.simpleName+if(e is HubFailure)":"+e.status+":"+e.code.takeIf {it.matches(Regex("[A-Z_]+"))}.orEmpty() else "")
            if(expected==bound){transportBlocked=e is HubFailure&&e.status in listOf(401,403,404);mutable.update {it.copy(ready=true,available=false,error=if(e is HubFailure && e.status==404)"当前入口尚未支持手机工具" else "暂时无法连接手机工具")}}
        }
        finally {if(expected==bound){mutable.update {it.copy(busy=false)};onVisible();syncControlConfig();if(!mutable.value.available&&!transportBlocked&&(control.enabled.value||mutable.value.grant.enabled)&&refreshRetry?.isActive!=true)refreshRetry=scope.launch{delay(15000);refreshRetry=null;if(expected==bound)refresh()}}}
    }}}
    private suspend fun loadCalendarsNow() {
        val expected=bound
        // A system permission from an earlier Hub session is not this session's
        // opt-in. Avoid querying the provider before the user enables reading.
        if(!mutable.value.grant.read || !permission(Manifest.permission.READ_CALENDAR)) {mutable.update {it.copy(calendars=emptyList())};return}
        val rows=withContext(Dispatchers.IO){backend.calendars()}
        if(expected!=bound || !mutable.value.grant.read || !permission(Manifest.permission.READ_CALENDAR))return
        mutable.update {it.copy(calendars=rows.objects().map {row->DeviceToolChoice(row.str("id"),row.str("name"),row.optBoolean("canWrite"))})}
    }
    fun loadCalendars() {scope.launch {try{loadCalendarsNow()}catch(_:Exception){mutable.update {it.copy(error="无法读取系统日历")}}}}
    fun edit(grant:CalendarGrant) {
        revision++
        val read=grant.read&&permission(Manifest.permission.READ_CALENDAR)
        val safe=grant.copy(enabled=false,read=read,write=read&&grant.write&&permission(Manifest.permission.WRITE_CALENDAR))
        mutable.update {it.copy(grant=safe,running=false,error="")};persist(safe)
        context.stopService(Intent(context,DeviceToolsService::class.java))
        val a=api;val expected=bound
        scope.launch {mutex.withLock {if(a!=null && expected==bound && mutable.value.available)runCatching {a.request("/api/device-tools/config",config(mutable.value.grant.copy(enabled=false)))};onVisible()}}
    }
    fun disable()=edit(mutable.value.grant.copy(enabled=false))
    fun disableAll(){control.disable();disable()}
    fun enable() {scope.launch {mutex.withLock {
        val a=api ?: return@withLock;val expected=bound;val expectedRevision=revision;val g=mutable.value.grant
        if(!mutable.value.available || !g.read || g.calendars.isEmpty() || g.computers.isEmpty() || !permission(Manifest.permission.READ_CALENDAR)) {
            mutable.update {it.copy(error="请先选择电脑、日历并允许读取")};return@withLock
        }
        if(Build.VERSION.SDK_INT>=33 && !permission(Manifest.permission.POST_NOTIFICATIONS)) {mutable.update {it.copy(error="请允许通知后连接")};return@withLock}
        mutable.update {it.copy(busy=true,error="")}
        try {
            a.request("/api/device-tools/config",config(g.copy(enabled=true)))
            if(bound!=expected || revision!=expectedRevision)return@withLock
            val enabled=g.copy(enabled=true);persist(enabled);mutable.update {it.copy(grant=enabled)}
            ContextCompat.startForegroundService(context,Intent(context,DeviceToolsService::class.java))
        } catch(e:CancellationException){throw e} catch(_:Exception) {
            if(bound==expected && revision==expectedRevision) {val disabled=g.copy(enabled=false);persist(disabled);mutable.update {it.copy(grant=disabled,error="连接未开启，请重试")}}
        } finally {if(bound==expected)mutable.update {it.copy(busy=false)}}
    }}}
    fun onVisible() {
        if(anyEnabled() && !mutable.value.running && mutable.value.available && (controlEnabled()||permission(Manifest.permission.READ_CALENDAR)) && (Build.VERSION.SDK_INT<33 || permission(Manifest.permission.POST_NOTIFICATIONS)))
            runCatching {ContextCompat.startForegroundService(context,Intent(context,DeviceToolsService::class.java))}
    }
    fun onForeground(){if(transportBlocked||!mutable.value.available)refresh()else{syncControlConfig();onVisible()}}
    fun stopped() {mutable.update {it.copy(running=false)}}
    suspend fun serve() {
        val expected=bound;val a=api ?: return;val phone=mutable.value.deviceId
        if(expected.isBlank() || phone.isBlank())return
        val journal=FileDeviceOperationJournal(context,"$expected|$phone")
        val executor=CalendarToolExecutor(backend,journal,{permission(Manifest.permission.READ_CALENDAR)},{permission(Manifest.permission.WRITE_CALENDAR)})
        var failures=0
        try {
            while(currentCoroutineContext().isActive && expected==bound && anyEnabled()) {
                val seen=a.realtimeVersion("phone-tools")
                val g=mutable.value.grant
                val actions=mutableListOf<String>()
                if(g.enabled&&permission(Manifest.permission.READ_CALENDAR)) {actions.addAll(listOf("calendar.list","calendar.events"));if(g.write&&permission(Manifest.permission.WRITE_CALENDAR))actions.add("calendar.create")}
                if(controlEnabled())actions.addAll(control.client.state.value.actions)
                var pause=20000L
                try {
                    val results=withContext(Dispatchers.IO){journal.pending()}
                    val reply=a.request("/api/device-tools/sync",JSONObject().put("results",results).put("availableActions",JSONArray(actions)).put("accepting",true))
                    if(expected!=bound || !anyEnabled())return
                    require(reply.str("deviceId")==phone)
                    withContext(Dispatchers.IO){journal.acknowledge(reply.arr("acknowledgements"))}
                    mutable.update {it.copy(running=true,error="")};failures=0
                    for(command in reply.arr("commands").objects()) {
                        if(expected!=bound || !anyEnabled())return
                        try {a.request("/api/device-tools/authorize",JSONObject().put("operationId",command.str("operationId")).put("deliveryToken",command.str("deliveryToken")).put("digest",command.str("digest")))}
                        catch(e:HubFailure){if(deviceToolRecovery(e.status,true)==DeviceToolRecovery.SKIP_COMMAND)continue else throw e} // one revoked/expired command must not turn the user's feature off
                        if(expected!=bound || !anyEnabled())return
                        withContext(Dispatchers.IO){
                            val result=if(command.str("action").startsWith("control.")) executePhoneControl(command,phone,expected,journal,control){expected==bound&&controlEnabled()} else executor.execute(command,phone,mutable.value.grant)
                            // Denied-before-execution results also need a durable receipt.
                            if(journal.get(command.str("operationId"))==null)journal.put(command.str("operationId"),JSONObject().put("digest",command.str("digest")).put("createdAt",command.optLong("createdAt")).put("action",command.str("action")).put("result",result))
                        }
                    }
                    pause=reply.optLong("nextPollMs",20000).coerceIn(2000,60000)
                    // Durable result upload is the next sync, not the next poll.
                    if(reply.arr("commands").length()>0)pause=0
                    else if(a.realtimeConnected)pause=20000
                } catch(e:CancellationException){throw e} catch(e:Exception) {
                    if(expected!=bound)return
                    mutable.update {it.copy(running=false)}
                    if(deviceToolRecovery((e as? HubFailure)?.status)==DeviceToolRecovery.REAUTHORIZE) {transportBlocked=true;control.markRemote(false);mutable.update{it.copy(error="工厂连接需要重新确认")};return}
                    if(control.enabled.value){control.markRemote(false);syncControlConfig()}
                    failures++;pause=(20000L*failures.coerceAtMost(3)).coerceAtMost(60000)
                }
                a.waitRealtime("phone-tools",seen,pause)
            }
        } finally {if(expected==bound)stopped()}
    }
}
