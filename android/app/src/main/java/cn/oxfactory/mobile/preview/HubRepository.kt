package cn.oxfactory.mobile.preview

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Base64
import androidx.core.content.ContextCompat
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

class HubRepository(private val context: Context,
    private val newApi:(String,CookieStorage,Boolean)->HubApi={origin,v,realtime->HubApi(origin,v,realtime)}) {
    internal fun deviceToolApi():HubApi = api
    val scope = CoroutineScope(SupervisorJob()+Dispatchers.IO)
    private val db = LocalStore(context)
    private val diagnostics = MobileDiagnostics({db.get(it)},{k,v->db.put(k,v)},BuildConfig.VERSION_CODE)
    private val diagnosticFlights = ConcurrentHashMap.newKeySet<String>()
    private val diagnosticRetry = ConcurrentHashMap<String,Pair<Long,Long>>()
    private val prefs = context.getSharedPreferences("native-settings",0)
    private val vault = SessionVault(context)
    private val avatarStore = AvatarStore(context)
    private val imageStore = ImageCache(File(context.filesDir,"received/images-v1"))
    private val imageLocks = ConcurrentHashMap<String,Mutex>()
    private val uploadLocks = ConcurrentHashMap<String,Mutex>()
    private val quotaFlights=ConcurrentHashMap.newKeySet<String>()
    private val quotaFailures=ConcurrentHashMap<String,Long>()
    private val uploadBudget = Semaphore(1)
    private val previewBudget = Semaphore(2)
    private val previewStore = ImageCache(File(context.filesDir,"received/previews-v1"))
    private val avatarLock = Mutex()
    private var avatarRetryAfter = 0L
    private val mutable = MutableStateFlow(HubUiState(endpoint=prefs.getString("endpoint",null) ?: HubUiState().endpoint,
        theme=prefs.getString("theme","paper") ?: "paper",reduceMotion=prefs.getBoolean("reduce-motion",false),
        chatFont=ChatFont.fromId(prefs.getString("chat-font",null)),
        realtimeEnabled=smartTransport(prefs.getString("endpoint",null) ?: CLOUD_LINK,prefs.getBoolean("lan-realtime",false))))
    val state = mutable.asStateFlow()
    @Volatile private var api = newApi(mutable.value.endpoint,vault,mutable.value.realtimeEnabled)
    @Volatile private var foreground = false
    @Volatile private var inputAt=android.os.SystemClock.elapsedRealtime()
    @Volatile private var awayAt=inputAt
    @Volatile private var linkBudget=0
    private val habits=ConcurrentHashMap<String,String>()
    private fun phase():LinkPhase {
        val now=android.os.SystemClock.elapsedRealtime()
        val s=mutable.value
        return linkPhase(foreground,s.activeWorker.isNotBlank(),s.deliveries.any{it.pending},now-inputAt,now-awayAt)
    }
    fun interacted(){
        val now=android.os.SystemClock.elapsedRealtime()
        val wake=now-inputAt>60_000
        inputAt=now
        if(wake)syncWake.trySend(Unit)
    }
    private val detailLocks = ConcurrentHashMap<String,Mutex>()
    private val stateLock = Mutex()
    private val connectionLock = Mutex()
    private val deliveryLock = Mutex()
    private val backgroundLock = Mutex()
    private val usageLock = Mutex()
    private val cacheLock = Mutex()
    private val usageRequest = AtomicLong()
    private val syncWake = Channel<Unit>(Channel.CONFLATED)
    @Volatile private var switchSafe=false
    private val routes=TrustedRoutes(context,scope){if(foreground)syncWake.trySend(Unit)}
    fun switchWindow(safe:Boolean){val old=switchSafe;switchSafe=safe;if(!old&&safe&&routes.enabled)syncWake.trySend(Unit)}
    fun autoRoute(enabled:Boolean){
        if(enabled) {
            val net=routes.wifi()
            if(net==null || api.origin!=HOME_LAN_HTTP_ORIGIN || !mutable.value.authenticated ||
                db.get("last-account:$CLOUD_LINK").isBlank()){
                mutable.update{it.copy(error="请先配对公网，再在家中 Wi-Fi 连接局域网后开启")};return
            }
            routes.trust(net)
            // The trust is process-local. A cold start must not probe a new WLAN.
            prefs.edit().putString("endpoint",CLOUD_LINK).apply()
        } else {
            routes.disable()
            prefs.edit().putString("endpoint",api.origin).apply()
        }
        mutable.update{it.copy(autoRoute=routes.enabled)}
    }
    private suspend fun checkRoute(){
        val s=mutable.value
        fun safe()=foreground && switchSafe && s.authenticated && s.activeWorker.isBlank() &&
            s.deliveries.none{it.pending} && s.resolvingApprovals.isEmpty() && s.activeApproval()==null &&
            !s.refreshing && !s.loadingWorker
        if(!routes.enabled || !safe() || !connectionLock.tryLock())return
        var candidate:HubApi?=null
        try {
            val target=routes.next(s.endpoint,stateFailures>=2 || (s.device?.online==false && s.lastSync>0))?:return
            val account=db.get("last-account:$target")
            if(account.isBlank())return
            val a=newApi(target,vault,true);candidate=a
            if(target==HOME_LAN_HTTP_ORIGIN)a.routeAllowed={routes.home()}
            if(!a.hasSavedSession())return
            val me=withTimeoutOrNull(5500){a.me()}?:return
            if(accountScope(target,me.str("principalId").ifBlank{me.str("id")})!=account)return
            val preview=withTimeoutOrNull(6000){a.request("/api/state")}?:return
            val saved=db.get("selected:$account")
            if(preview.arr("devices").objects().none{it.optBoolean("online")&&(saved.isBlank()||it.str("id")==saved)})return
            if(!safe() || !routes.enabled || target==HOME_LAN_HTTP_ORIGIN && !routes.home())return
            val current=mutable.value
            if(current.account!=s.account||current.sessionId!=s.sessionId||current.activeWorker.isNotEmpty()||
                current.deliveries.any{it.pending}||current.activeApproval()!=null||current.resolvingApprovals.isNotEmpty())return
            val old=api;api=a;wireRealtime(a);old.close()
            prefs.edit().putString("endpoint",CLOUD_LINK).apply()
            stateFailures=0;linkBudget=0;adopt(a,me);recoverDeliveries();recoverImageUploads()
            mutable.update{it.copy(autoRoute=true,realtimeConnected=a.realtimeConnected)}
        } catch(e:CancellationException){throw e} catch(_:Exception){ /* the current route remains authoritative */ }
        finally{if(candidate!==api)candidate?.close();connectionLock.unlock()}
    }
    @Volatile private var stateFailures = 0
    private val visitIds=AtomicLong()
    private val readLane=ReadLane(scope)
    private val readRevisions = ConcurrentHashMap<String,String>()
    private val readOverrides = ConcurrentHashMap<String,Pair<Long,JSONObject>>()
    private var lastDetail = 0L
    @Volatile private var nextPrefetchAt = 0L
    private val detailVersions=ConcurrentHashMap<String,Pair<String,Long>>()
    private val previewRecords=ConcurrentHashMap<String,PreviewRecord>()
    init {
        wireRealtime(api)
        scope.launch {
            imageStore.discardIncomplete()
            previewStore.discardIncomplete()
            val account = db.get("last-account:${api.origin}")
            if(account.isNotBlank()) restore(account)
            mutable.update { it.copy(ready=true) }; authenticate()
            while(isActive) {
                if(foreground && !mutable.value.authenticated && !mutable.value.loginRequired) authenticate()
                if(routes.enabled)checkRoute()
                if(routes.enabled && api.origin==HOME_LAN_HTTP_ORIGIN && !routes.home()){
                    api.rest()
                    mutable.update{it.copy(devices=it.devices.map{d->d.copy(online=false)})}
                    withTimeoutOrNull(6000){syncWake.receive()}; continue
                }
                val currentPhase=phase()
                api.phase(if(!foreground)"sleep" else if(currentPhase==LinkPhase.IDLE)"idle" else "active")
                if(currentPhase==LinkPhase.SLEEP)api.rest()
                else if(mutable.value.authenticated) {
                    refreshNow()
                    val s=mutable.value
                    if(foreground && s.activeWorker.isNotBlank() && System.currentTimeMillis()-lastDetail > (if(api.realtimeConnected)950L else 4000L)) {
                        val w=s.workers.find {it.id==s.activeWorker};val seen=detailVersions[conversationScope(s.account,s.selected,s.activeWorker)]
                        val revision=if(w!=null && s.device!=null)previewCandidate(s.device!!,w).revision else ""
                        if(seen==null || seen.first!=revision || System.currentTimeMillis()-seen.second > (if(w?.busy==true)5000L else 60_000L)) scope.launch { loadWorker(s.activeWorker,ConversationLoad.POLL,s.account,s.selected) }
                    }
                    prefetch()
                }
                // Best effort while the process lives, not a permanent foreground
                // service. Android may suspend/kill us; resume wakes immediately.
                val pause=watchdog(currentPhase,api.realtimeConnected,linkBudget,stateFailures)
                val due=if(currentPhase==LinkPhase.BACKGROUND)
                    minOf(pause,(180_000-(android.os.SystemClock.elapsedRealtime()-awayAt)).coerceAtLeast(100L)) else pause
                val notified=withTimeoutOrNull(due) {syncWake.receive()}!=null
                if(notified && api.realtimeConnected && stateFailures==0) {
                    // Merge back-to-back state hints, never delay the receipt waiter.
                    delay(if(foreground)140 else 900)
                    syncWake.tryReceive()
                }
            }
        }
    }
    private fun diagScope(account:String,device:String):String? =
        if(account.isBlank() || device.isBlank()) null else conversationScope(account,device,"client-diagnostics")
    private fun diag(a:HubApi,account:String,device:String,stage:String,code:String?,http:Int=0,ms:Long=0,age:Long=-1,operation:String?=null,transition:Boolean=true) {
        val key=diagScope(account,device)?:return
        // A full disk must never fail the user's original operation.
        runCatching {if(transition)diagnostics.transition(key,stage,code,diagnosticTransport(a),http,ms,age,operation)
            else if(code!=null)diagnostics.issue(key,stage,code,diagnosticTransport(a),http,ms,age,operation)}
    }
    private fun flushDiagnostics(a:HubApi,s:HubUiState) {
        if(!current(a,s.account) || !s.authenticated)return
        for(d in s.devices) {
            if(!d.online || !d.mobileDiagnostics || !d.supports("mobile-diagnostics-v1"))continue
            val key=diagScope(s.account,d.id)?:continue
            val now=android.os.SystemClock.elapsedRealtime()
            if((diagnosticRetry[key]?.first?:0)>now || diagnosticFlights.contains(key))continue
            val batch=runCatching {diagnostics.pending(key)}.getOrNull()?:continue
            if(batch.length()==0 || !diagnosticFlights.add(key))continue
            scope.launch {
                try {
                    if(!current(a,s.account) || mutable.value.sessionId!=s.sessionId)return@launch
                    val env=HubApi.envelope(d.id,"diagnostics.report",json("events" to batch))
                    val result=a.awaitReceipt(a.submit(env),maxMillis=55_000,slowRead=true)
                    val ack=result.arr("accepted")
                    val ids=(0 until ack.length()).map{ack.getString(it)}.toSet()
                    check(ids==batch.objects().map{it.str("id")}.toSet())
                    diagnostics.acknowledge(key,ids)
                    diagnosticRetry[key]=(android.os.SystemClock.elapsedRealtime()+30_000L) to 0L
                } catch(e:CancellationException){throw e}
                catch(_:Exception) {
                    val backoff=((diagnosticRetry[key]?.second?:0L)*2).coerceIn(30_000L,600_000L)
                    diagnosticRetry[key]=(android.os.SystemClock.elapsedRealtime()+backoff) to backoff
                } finally {diagnosticFlights.remove(key)}
            }
        }
    }
    private fun wireRealtime(a:HubApi) {
        if(a.origin==HOME_LAN_HTTP_ORIGIN)a.routeAllowed={!routes.enabled || routes.home()}
        // Capture the account at the start, not after a slow response or switch.
        a.onDiagnosticCommand={device,action,id->
            val account=mutable.value.account
            val sink:(Throwable?,Long)->Unit={e,ms->
                if(current(a,account))diag(a,account,device,action,e?.let(::diagnosticCode),(e as? HubFailure)?.status?:0,ms,operation=id)
            }
            sink
        }
        a.onRealtimeEvent={topic->
        if(current(a)) {
            val s=mutable.value
            if(topic=="disconnected" || topic=="connected")
                diag(a,s.account,s.selected,"socket",if(topic=="disconnected")"WS_DISCONNECTED" else null)
            mutable.update{it.copy(realtimeConnected=a.realtimeConnected)}
            if(topic in setOf("connected","disconnected") || topic=="state" && foreground) syncWake.trySend(Unit)
        }
    }}
    private fun current(a: HubApi, account: String? = null) = a === api && (account == null || mutable.value.account == account)
    private fun restore(account: String) {
        val cached = runCatching { JSONObject(db.get("state:$account","{}")) }.getOrDefault(JSONObject())
        val devices=cached.arr("devices").objects().map(HubDevice::from).map {d->d.copy(online=false)}
        mutable.update { it.copy(account=account,devices=devices,
            selected=selectedCachedDevice(devices,db.get("selected:$account")),hasCache=cached.has("devices"),deliveries=db.deliveries(account),imageUploads=db.imageUploads(account)) }
        scope.launch {warmAvatars()}
    }
    private fun adopt(a: HubApi, me: JSONObject) {
        if(!current(a)) return
        val principal=me.str("principalId").ifBlank { me.str("id") }; require(principal.isNotBlank())
        val account=accountScope(a.origin,principal)
        if(mutable.value.account != account) { mutable.update { HubUiState(endpoint=a.origin,theme=it.theme,reduceMotion=it.reduceMotion,chatFont=it.chatFont,ready=true,realtimeEnabled=a.realtimeEnabled,realtimeConnected=a.realtimeConnected) }; restore(account) }
        db.put("last-account:${a.origin}",account)
        mutable.update { it.copy(account=account,principal=principal,sessionId=me.str("id"),attentionEdits=if(it.sessionId==me.str("id"))it.attentionEdits else emptyMap(),authenticated=true,loginRequired=false,error="") }
    }
    private suspend fun authenticate(userInitiated: Boolean=false) {
        // A requested refresh must not silently disappear behind an automatic
        // attempt. Automatic polling still coalesces instead of queueing.
        if(userInitiated) connectionLock.lock() else if(!connectionLock.tryLock()) return
        val a=api
        try {
            if(mutable.value.authenticated) return
            if(vault.read().arr(a.origin).length()==0) return
            adopt(a,a.me()); refreshNow(true); recoverDeliveries(); recoverImageUploads()
        } catch(e: CancellationException) { throw e }
        catch(e: Exception) { val s=mutable.value;if(current(a))diag(a,s.account,s.selected,"auth",diagnosticCode(e),(e as? HubFailure)?.status?:0);if(announceConnectionFailure(userInitiated,(e as? HubFailure)?.status)) fail(e,a) }
        finally { connectionLock.unlock() }
    }
    fun login(endpoint: String, code: String, realtime:Boolean=false, onResult: (Boolean)->Unit = {}) = scope.launch {
        var succeeded=false
        connectionLock.withLock {
            var origin=""
            var candidate:HubApi?=null
            try {
                origin=normalizeHub(endpoint)
                fun canSwitch() = mutable.value.deliveries.none {it.pending} || (origin==api.origin && !mutable.value.authenticated)
                require(canSwitch()) { "请先等待当前发送结束" }
                val a=newApi(origin,vault,smartTransport(origin,realtime)); mutable.update { it.copy(refreshing=true,error="") }
                candidate=a
                val me=a.connect(code)
                // A send may have started while the other Hub was being checked.
                require(canSwitch()) { "请先等待当前发送结束" }
                routes.disable();val previous=api;api=a;wireRealtime(a);previous.close()
                prefs.edit().putString("endpoint",origin).apply {if(origin==HOME_LAN_HTTP_ORIGIN)putBoolean("lan-realtime",a.realtimeEnabled)}.apply()
                adopt(a,me); mutable.update { it.copy(endpoint=origin,autoRoute=false,realtimeEnabled=a.realtimeEnabled,realtimeConnected=a.realtimeConnected) };syncWake.trySend(Unit); refreshNow(true); recoverDeliveries(); recoverImageUploads()
                succeeded=true
            } catch(e: CancellationException) { throw e }
            catch(e: Exception) {
                // A failed switch must not log out the still-valid source Hub.
                if(origin==api.origin) fail(e) else mutable.update {it.copy(error=safeError(e))}
            } finally { if(candidate!==api)candidate?.close();mutable.update { it.copy(refreshing=false) } }
        }
        withContext(Dispatchers.Main) { onResult(succeeded) }
    }
    fun logout() = scope.launch { connectionLock.withLock {
        try {
            require(mutable.value.deliveries.none { it.pending }) { "请先等待当前发送结束" }
            val a=api; a.logout(); routes.disable(); ViewerImages.clear(); db.put("last-account:${a.origin}","")
            mutable.update { HubUiState(endpoint=it.endpoint,theme=it.theme,reduceMotion=it.reduceMotion,chatFont=it.chatFont,ready=true,realtimeEnabled=it.realtimeEnabled) }
        } catch(e: Exception) { fail(e) }
    } }
    fun visible(value: Boolean) {
        val resumed=value && !foreground
        foreground=value
        if(resumed){nextPrefetchAt=0;inputAt=android.os.SystemClock.elapsedRealtime()}
        if(!value)awayAt=android.os.SystemClock.elapsedRealtime()
        syncWake.trySend(Unit)
    }
    fun refresh() = scope.launch { if(!mutable.value.authenticated) authenticate(userInitiated=true) else refreshNow(visible=true); mutable.value.activeWorker.takeIf { it.isNotBlank() }?.let { loadWorker(it,ConversationLoad.MANUAL) } }
    private suspend fun refreshNow(wait: Boolean=false,visible: Boolean=wait) {
        if(wait) stateLock.lock() else if(!stateLock.tryLock()) return
        val a=api; val account=mutable.value.account;val started=android.os.SystemClock.elapsedRealtime()
        try {
            if(!mutable.value.authenticated) return
            if(visible) mutable.update { it.copy(refreshing=true) }
            val data=a.request("/api/state"); if(!current(a,account)) return
            linkBudget=data.optInt("linkBudget",0).coerceIn(0,2)
            val devices=data.arr("devices").objects().map { d ->
                val observed=millis(d.obj("snapshot").str("observedAt"))
                d.obj("snapshot").arr("workers").objects().forEach { w ->
                    val key=conversationScope(account,d.str("id"),w.str("id")); val override=readOverrides[key]
                    if(override != null) {
                        if(observed >= override.first) readOverrides.remove(key)
                        else applyReadCounts(w, override.second)
                    }
                }; HubDevice.from(d)
            }
            db.put("state:$account",data.toString())
            mutable.update { if(it.account==account && current(a)) it.withDevices(devices,System.currentTimeMillis()).copy(linkBudget=linkBudget,linkUnits=data.optInt("linkUnits",-1)) else it }
            val s=mutable.value
            if(current(a,account)) {
                val took=android.os.SystemClock.elapsedRealtime()-started
                diag(a,account,s.selected,"auth",null)
                diag(a,account,s.selected,"state",if(took>=5000)"SLOW_STATE_READ" else null,ms=took)
                val raw=data.arr("devices").objects().find {it.str("id")==s.selected}
                if(raw!=null) {
                    val seen=raw.optLong("lastSeenAt",0)
                    val serverAt=millis(data.str("generatedAt")).takeIf {it>0}?:System.currentTimeMillis()
                    val age=if(seen>0)(serverAt-seen).coerceAtLeast(0) else -1L
                    diag(a,account,s.selected,"device",diagnosticDeviceIssue(raw.optBoolean("online"),raw.obj("snapshot").optBoolean("reachable"),age),age=age)
                }
                flushDiagnostics(a,s)
            }
            stateFailures=0
            if(foreground && linkBudget<2)scope.launch {warmAvatars()}
        } catch(e:CancellationException) {throw e}
        catch(e: Exception) { if(current(a,account)){stateFailures=(stateFailures+1).coerceAtMost(5);diag(a,account,mutable.value.selected,"state",diagnosticCode(e),(e as? HubFailure)?.status?:0,android.os.SystemClock.elapsedRealtime()-started)};if(visible || e is HubFailure && e.status==401) fail(e,a) } finally { if(visible && current(a)) mutable.update { it.copy(refreshing=false) }; stateLock.unlock() }
    }
    fun selectDevice(id: String) {
        val s=mutable.value; if(s.devices.none { it.id==id }) return
        db.put("selected:${s.account}",id)
        mutable.update { it.copy(selected=id,activeWorker="",messages=emptyList(),history=ChatHistory(),quota=QuotaPanelState(),usage=null,usageLoading=false,loadingWorker=false,workerLoadCompletedAt=0,avatarFiles=emptyMap()) }
        avatarRetryAfter=0;scope.launch {warmAvatars()}
    }
    fun openWorker(id: String) {
        val s=mutable.value; if(s.workers.none { it.id==id }) return
        val visitKey=conversationScope(s.account,s.selected,id)
        val whenOpened=System.currentTimeMillis()
        db.put("visited:$visitKey",whenOpened.toString())
        val visits=recentVisits(habits[visitKey]?:db.get("visits:$visitKey"),whenOpened)
        if(whenOpened-(visits.lastOrNull()?:0L)>30_000){
            val encoded=(visits+whenOpened).takeLast(24).joinToString(",")
            habits[visitKey]=encoded;db.put("visits:$visitKey",encoded)
        }
        val visit=visitIds.incrementAndGet()
        mutable.update { it.copy(activeWorker=id,messages=emptyList(),history=ChatHistory(visit=visit),error="",loadingWorker=false,workerLoadCompletedAt=0) }
        scope.launch {
            cacheLock.withLock {
                val cached=db.chatPage(visitKey)
                mutable.update { if(it.account==s.account && it.selected==s.selected && it.activeWorker==id && it.history.visit==visit)
                    it.copy(messages=appendWindow(it.messages,cached.rows),history=it.history.copy(before=cached.next)) else it }
            }
            if(mutable.value.history.visit==visit)loadWorker(id,ConversationLoad.ENTER,s.account,s.selected)
        }
        scope.launch {warmAvatars()}
    }
    fun closeWorker() { mutable.update { it.copy(activeWorker="",messages=emptyList(),history=ChatHistory(),loadingWorker=false,workerLoadCompletedAt=0) } }
    private fun HubUiState.sameChat(s:HubUiState) = account==s.account && selected==s.selected &&
        sessionId==s.sessionId && activeWorker==s.activeWorker && history.visit==s.history.visit

    private suspend fun loadWorker(worker: String, reason: ConversationLoad, expectedAccount:String?=null, expectedDevice:String?=null) {
        val s=mutable.value; val a=api; val device=s.device ?: return
        if(expectedAccount!=null && expectedAccount!=s.account || expectedDevice!=null && expectedDevice!=device.id)return
        if(!s.authenticated || !device.online) return
        val key=conversationScope(s.account,device.id,worker); val lock=detailLocks.getOrPut(key) { Mutex() }
        if(reason.visibleFeedback) lock.lock() else if(!lock.tryLock()) return
        fun currentSession()=current(a,s.account) && mutable.value.sessionId==s.sessionId && mutable.value.authenticated
        fun active()=currentSession() && s.activeWorker==worker && mutable.value.sameChat(s)
        try {
            if(!currentSession() || reason.markRead && !active()) return
            if(reason.visibleFeedback && active()) mutable.update { if(it.sameChat(s))it.copy(loadingWorker=true,workerLoadCompletedAt=0) else it }
            if(reason.markRead && active()) lastDetail=System.currentTimeMillis()
            savePreviewRecord(key,previewRecord(key).copy(attemptAt=System.currentTimeMillis()))
            val history=reason.markRead && device.supports("read-history-v1")
            val generation=db.cacheGeneration(s.account)
            val state=mutable.value.history
            var paged=history && device.supports("history-pages-v1") && !state.legacy
            suspend fun request()=a.command(device.id,"worker.detail",json("worker" to worker).apply {
                if(history) put("readHistory",true) else put("preview",true)
                if(paged) {
                    put("page","head")
                    if(state.revision.isNotEmpty() && reason!=ConversationLoad.MANUAL) put("base",state.revision)
                }
            },!reason.markRead)
            val result=try { request() } catch(e:HubFailure) {
                // A connector and its relay may be upgraded separately.
                if(!paged || e.code !in listOf("UNKNOWN_FIELD","HISTORY_UNSUPPORTED") || !active())throw e
                paged=false
                mutable.update {if(it.sameChat(s))it.copy(history=it.history.copy(legacy=true,revision="",next="")) else it}
                request()
            }
            if(!currentSession() || reason.markRead && !active())return
            val latest=mutable.value.devices.find {it.id==device.id}?:return
            if(paged && (result.obj("worker").str("id")!=worker || result.str("revision").isEmpty())) throw IOException("会话分页响应无效")
            val changes=detailEntries(result,preview=!history)
            cacheLock.withLock {
                if(!currentSession() || reason.markRead && !active())return
                if(paged && result.str("deltaFrom").isNotEmpty() && result.str("deltaFrom")!=mutable.value.history.revision)return
                if(!db.mergeScoped(s.account,key,changes,generation))return
                val candidate=device.workers.find {it.id==worker}?.let {previewCandidate(device,it)}
                val behind=detailBehindSnapshot(result,latest,worker)
                val at=System.currentTimeMillis()
                if(candidate!=null && !behind) {
                    savePreviewRecord(key,PreviewRecord(candidate.revision,candidate.terminalRevision,at,at))
                    detailVersions[key]=candidate.revision to at
                } else savePreviewRecord(key,previewRecord(key).copy(fetchedAt=at,retryAt=at+10000))
                if(active()) {
                    val rows=db.canonical(key,changes)
                    mutable.update { if(it.sameChat(s))it.copy(messages=appendWindow(it.messages,rows),
                        history=if(paged)it.history.head(result) else it.history,
                        loadingWorker=if(reason.visibleFeedback) false else it.loadingWorker,
                        workerLoadCompletedAt=if(reason.visibleFeedback) System.currentTimeMillis() else it.workerLoadCompletedAt) else it }
                }
            }
            if(history && foreground && active() && device.role in listOf("owner","operator"))
                acknowledgeHistory(key,s,a,device,result.obj("historyRead"),generation,paged)
        } catch(e:CancellationException) {throw e}
        catch(e: Exception) {if(currentSession())savePreviewRecord(key,previewFailed(previewRecord(key),System.currentTimeMillis()));if(reason.visibleFeedback && active()) fail(e,a) else if(e is HubFailure && e.status==401 && currentSession()) fail(e,a) }
        finally { lock.unlock(); if(reason.visibleFeedback && active()) mutable.update { if(it.sameChat(s))it.copy(loadingWorker=false) else it } }
    }

    private fun acknowledgeHistory(key:String,s:HubUiState,a:HubApi,device:HubDevice,read:JSONObject,generation:Long,compact:Boolean) {
        val revision=read.str("revision");val token=read.str("token")
        if(token.isEmpty() || revision.isEmpty() || !read.optBoolean("unread") || readRevisions[key]==revision)return
        val worker=s.activeWorker
        readLane.offer(key) {
            fun valid()=current(a,s.account) && mutable.value.sameChat(s) && mutable.value.authenticated && db.cacheGeneration(s.account)==generation
            try {
                if(!foreground || !valid() || readRevisions[key]==revision)return@offer
                val ack=a.command(device.id,"read.mark",json("worker" to worker,"tokens" to JSONArray(listOf(token))).apply {
                    if(compact)put("compact",true)
                })
                if(!valid() || ack.arr("acknowledged").optString(0)!=revision)return@offer
                readRevisions[key]=revision
                // New relays push the authoritative snapshot; never zero a
                // badge locally based on an older response or a guessed count.
                val at=millis(ack.str("observedAt"))
                val patch=ack.optJSONObject("worker")?:return@offer
                if(patch.str("id")!=worker || at<=0)return@offer
                readOverrides[key]=at to patch
                mutable.update { ui ->
                    if(!ui.sameChat(s) || !current(a))ui else ui.copy(devices=ui.devices.map { d ->
                        if(d.id!=device.id || millis(d.snapshot.str("observedAt"))>=at)d
                        else d.patchWorker(worker) { applyReadCounts(it,patch) }
                    })
                }
            } catch(e:CancellationException){throw e}
            catch(e:Exception){
                if(valid()){
                    if(e is HubFailure && e.status==401)fail(e,a)
                    else {detailVersions.remove(key);syncWake.trySend(Unit)}
                }
            }
        }
    }

    fun openMailbox() = scope.launch {
        val s=mutable.value
        if(s.activeWorker.isEmpty())return@launch
        cacheLock.withLock {
            if(!mutable.value.sameChat(s))return@withLock
            val mail=db.mailbox(conversationScope(s.account,s.selected,s.activeWorker))
            mutable.update {if(it.sameChat(s))it.copy(messages=appendWindow(it.messages,mail))else it}
        }
    }

    fun loadOlder() = scope.launch {
        val s=mutable.value;val a=api;val device=s.device?:return@launch
        if(s.activeWorker.isBlank() || s.history.loading || !s.history.hasMore)return@launch
        while(true) {
            val ui=mutable.value
            if(!ui.sameChat(s) || ui.history.loading || ui.history.before!=s.history.before || ui.history.next!=s.history.next)return@launch
            if(mutable.compareAndSet(ui,ui.copy(history=ui.history.copy(loading=true,retry=false))))break
        }
        val key=conversationScope(s.account,device.id,s.activeWorker)
        val generation=db.cacheGeneration(s.account)
        fun valid()=current(a,s.account) && mutable.value.sameChat(s) && db.cacheGeneration(s.account)==generation
        try {
            val before=s.history.before
            if(before!=null)cacheLock.withLock {
                if(!valid())return@launch
                val page=db.chatPage(key,before)
                mutable.update {if(it.sameChat(s))it.copy(messages=appendWindow(it.messages,page.rows),
                    history=it.history.copy(before=page.next)) else it}
            }
            val cursor=s.history.next
            if(cursor.isEmpty() || !valid())return@launch
            if(!s.authenticated || !device.online || !device.supports("history-pages-v1"))throw IOException("需要连接电脑才能加载历史")
            val result=a.command(device.id,"worker.detail",json("worker" to s.activeWorker,"page" to cursor))
            if(!valid())return@launch
            require(result.obj("worker").str("id")==s.activeWorker && result.str("deltaFrom").isBlank() && result.has("next"))
            val changes=detailEntries(result)
            cacheLock.withLock {
                if(!valid() || cursor!=mutable.value.history.next)return@launch
                if(!db.mergeScoped(s.account,key,changes,generation))return@launch
                val rows=db.canonical(key,changes)
                mutable.update {if(it.sameChat(s))it.copy(messages=appendWindow(it.messages,rows),
                    history=it.history.older(cursor,result)) else it}
            }
        } catch(e:CancellationException){throw e}
        catch(e:Exception) {
            if(valid()) {
                if(e is HubFailure && e.status==401)fail(e,a)
                mutable.update {if(it.sameChat(s))it.copy(history=it.history.copy(retry=true))else it}
            }
        } finally {
            mutable.update {if(it.sameChat(s))it.copy(history=it.history.copy(loading=false))else it}
        }
    }
    private fun previewRecord(key:String)=previewRecords.getOrPut(key) {runCatching {PreviewRecord.from(JSONObject(db.get("preview-state:$key")))}.getOrDefault(PreviewRecord())}
    private fun savePreviewRecord(key:String,record:PreviewRecord) {previewRecords[key]=record;db.put("preview-state:$key",record.toJson().toString())}
    private suspend fun warmAvatars() {
        if(!avatarLock.tryLock())return
        val s=mutable.value;val a=api;val device=s.device
        try {
            if(device==null)return
            val files=device.workers.mapNotNull {w->avatarStore.cached(s.account,device.id,w.avatar)?.let {w.id to it.absolutePath}}.toMap()
            if(!current(a,s.account) || mutable.value.selected!=device.id)return
            mutable.update {it.withAvatarFiles(s.account,device.id,files)}
            if(!foreground || !s.authenticated || !device.online || !device.supports("avatar-thumbnails-v1") || s.deliveries.any {it.pending} || System.currentTimeMillis()<avatarRetryAfter)return
            val missing=device.workers.sortedWith(compareByDescending<HubWorker>{it.id==s.activeWorker}.thenByDescending {it.activity})
                .filter {validAvatarHash(it.avatar) && it.id !in files}.take(8)
            if(missing.isEmpty() || !backgroundLock.tryLock())return
            try {
                // Hub's background flag is reserved for worker.detail previews. Avatar reads
                // are already transient/viewer-priority; keep only the local background lock.
                val result=a.command(device.id,"avatars.read",json("workers" to JSONArray(missing.map {it.id})))
                if(!current(a,s.account) || mutable.value.selected!=device.id)return
                val expected=missing.associate {it.id to it.avatar}
                val rows=result.arr("avatars").objects();require(rows.size<=8)
                val received=rows.mapNotNull {asset->
                    val worker=asset.str("worker")
                    if(expected[worker]!=asset.str("hash"))null else runCatching {worker to avatarStore.save(s.account,device.id,asset).absolutePath}.getOrNull()
                }.toMap()
                mutable.update {it.withAvatarFiles(s.account,device.id,received)}
                avatarRetryAfter=System.currentTimeMillis()+if(received.isEmpty())60_000 else 4_000
            } finally {backgroundLock.unlock()}
        } catch(_:Exception) {avatarRetryAfter=System.currentTimeMillis()+60_000}
        finally {avatarLock.unlock()}
    }
    private fun prefetch() {
        val interval=previewInterval(phase(),linkBudget)?:return
        val interest=mutableMapOf<String,Int>()
        val s=mutable.value;val device=s.device;val now=System.currentTimeMillis()
        if(!s.authenticated || device?.online!=true || stateFailures>0 || foreground && s.activeWorker.isNotBlank() || s.deliveries.any {it.pending} || now<nextPrefetchAt || !backgroundLock.tryLock()) return
        val records=HashMap<String,PreviewRecord>()
        val candidates=device.workers.mapNotNull {w->
            val key=conversationScope(s.account,device.id,w.id);val record=previewRecord(key)
            val recent=recentVisits(habits.getOrPut(key){db.get("visits:$key")},now).size
            interest[w.id]=recent
            if(w.rawUnread<=0 && !w.busy && recent==0 && record.fetchedAt==0L)null else {
                val observed=previewObserved(record,now)
                if(observed!=record)savePreviewRecord(key,observed)
                records[w.id]=observed
                previewCandidate(device,w,recent>0)
            }
        }
        val candidate=selectPreviewCandidate(candidates,records,now,foreground,interest)
        if(candidate==null) {backgroundLock.unlock();return}
        nextPrefetchAt=now+interval
        scope.launch {try {loadWorker(candidate.worker,ConversationLoad.PREFETCH,s.account,device.id)}finally {nextPrefetchAt=System.currentTimeMillis()+interval;backgroundLock.unlock()}}
    }
    internal suspend fun controlQueued(t:QueueTarget,intent:String):String {
        val s=mutable.value;val a=api
        fun here()=current(a,t.account)&&mutable.value.sessionId==t.session&&mutable.value.selected==t.device&&mutable.value.activeWorker==t.worker
        require(here()&&s.writable&&s.device?.supports("talk-queue-control-v1")==true){"连接或员工已变更"}
        val entry=s.messages.firstOrNull{it.id=="request:"+t.request}
        require(entry!=null && queueTarget(s,t.device,t.worker,entry)==t && (intent=="cancel"||intent=="steer"&&t.canSteer)){"消息已离开队列，请刷新"}
        val body=json("worker" to t.worker,"requestId" to t.request,"originalId" to t.original)
        try {
            val result=a.command(t.device,"talk.queue.control",JSONObject(body.toString()).put("intent",intent))
            var status=result.str("state")
            val control=result.str("controlId")
            for(timeout in listOf(500L,1000L,1800L)){
                if(status!="submitted"||control.isBlank()||!here())break
                kotlinx.coroutines.delay(timeout)
                if(!here())break
                status=a.command(t.device,"talk.queue.status",JSONObject(body.toString()).put("controlId",control)).str("state")
            }
            return when(status){"cancelled"->"已取消排队";"steer-requested"->"已改为优先插话";"not-applied"->"操作未生效，请查看最新消息状态";else->"请求已提交，等待工厂确认"}
        } finally { if(here())scope.launch {loadWorker(t.worker,ConversationLoad.AFTER_SEND,t.account,t.device)} }
    }
    fun attention(worker: String, field: String, value: String?) {
        val s = mutable.value
        val a = api
        val key = s.selected to worker
        if (field !in setOf("attention", "manager") || s.activeWorker != worker || s.device?.role != "owner" || !s.writable) return
        if (field == "attention" && value !in attentionOptions) return
        val pending = AttentionEdit(saving = true, pendingMode = value.takeIf { field == "attention" })
        // Reserve on the caller thread, before a second tap can enqueue a duplicate command.
        var reservation: AttentionEdit
        while (true) {
            val ui = mutable.value
            if (a !== api || ui.account != s.account || ui.sessionId != s.sessionId || ui.selected != s.selected ||
                ui.activeWorker != worker || ui.device?.role != "owner" || !ui.writable) return
            val previous = ui.attentionEdits[key]
            if (previous?.saving == true) return
            reservation = pending.copy(confirmed = previous?.confirmed)
            if (mutable.compareAndSet(ui, ui.copy(attentionEdits = ui.attentionEdits + (key to reservation)))) break
        }
        scope.launch {
            var ack: AttentionReceipt? = null
            var error = "未确认保存结果，请刷新查看"
            try {
                val result = a.command(s.selected, "worker.attention.update", json("worker" to worker, field to value))
                ack = AttentionReceipt.parse(result, worker, field, value)
            } catch (e: CancellationException) { throw e }
            catch (e: HubFailure) {
                if (e.status == 401) fail(e, a)
                error = when (e.code) {
                    "ATTENTION_UPDATE_REJECTED" -> "设置被拒绝，请检查上下级关系后重试"
                    "TIMEOUT", "COMMAND_EXPIRED" -> "未确认保存结果，请刷新查看"
                    else -> safeError(e)
                }
            } catch (_: Exception) {
                // Unknown outcome, including an incomplete reply: never auto-resubmit a write.
            } finally {
                mutable.update { ui ->
                    if (ui.account != s.account || ui.sessionId != s.sessionId || !current(a)) ui
                    else ui.finishAttention(key, reservation, ack, error)
                }
                syncWake.trySend(Unit)
            }
        }
    }
    fun dismissAttentionFeedback(key: Pair<String, String>, edit: AttentionEdit) {
        mutable.update { ui ->
            if (ui.attentionEdits[key] !== edit || edit.saving) ui
            else ui.copy(attentionEdits = if (edit.confirmed == null) ui.attentionEdits - key
                else ui.attentionEdits + (key to edit.copy(feedback = "", failed = false)))
        }
    }
    fun draft(worker: String): String { val s=mutable.value; return db.get("draft:${conversationScope(s.account,s.selected,worker)}") }
    fun saveDraft(worker: String,text: String) { val s=mutable.value; db.put("draft:${conversationScope(s.account,s.selected,worker)}",text) }
    private fun attachments(account:String,device:String,worker:String):List<LocalAttachment> = JSONArray(db.get("files:${conversationScope(account,device,worker)}","[]")).objects().map(LocalAttachment::from)
    fun attachments(worker: String): List<LocalAttachment> { val s=mutable.value; return attachments(s.account,s.selected,worker) }
    fun removeAttachment(worker: String,id: String) {
        val s=mutable.value
        synchronized(db) {
            val remaining=attachments(s.account,s.selected,worker).filter { it.id!=id }; db.put("files:${conversationScope(s.account,s.selected,worker)}",JSONArray(remaining.map { it.toJson() }).toString())
            db.imageUpload(imageCacheKey(s.account,s.selected,worker,id))?.let {db.imageUpload(it.copy(phase="removed"))}
        }
        reloadImageUploads()
        // A private staged file can also be referenced by an already submitted operation; GC only on explicit data removal.
    }
    suspend fun importImage(worker:String,uri:Uri,account:String=mutable.value.account,device:String=mutable.value.selected,
        session:String=mutable.value.sessionId):LocalAttachment = withContext(Dispatchers.IO) {
        val s=mutable.value; val existing=attachments(s.account,s.selected,worker); require(existing.size<6) { "每次最多 6 张图片" }
        require(s.account.isNotBlank()&&s.selected.isNotBlank()&&worker.isNotBlank()) {"请先选择工厂和员工"}
        val importingJob=currentCoroutineContext()[Job]
        fun checkTarget(){importingJob?.ensureActive();val current=mutable.value
            require(account==current.account && device==current.selected && session==current.sessionId){"连接已切换，请重新选择图片"}}
        checkTarget()
        val id=UUID.randomUUID().toString(); val file=File(context.filesDir,"outgoing/$id").apply { parentFile?.mkdirs() }
        var inDraft=false
        try {
            val photo=ChatPhotoImport.stage(context.contentResolver,uri,file,::checkTarget)
            val a=LocalAttachment(id,photo.name,photo.mime,photo.size,file.absolutePath)
            synchronized(db) {
                checkTarget()
                val selected=attachments(s.account,s.selected,worker);require(selected.size<6) {"每次最多 6 张图片"}
                db.put("files:${conversationScope(s.account,s.selected,worker)}",JSONArray((selected+a).map { it.toJson() }).toString())
                inDraft=true
                db.imageUpload(ImageUpload(s.account,s.selected,worker,a,s.sessionId))
            }
            reloadImageUploads(); startDeliveryService()
            scope.launch {preupload(ImageUpload(s.account,s.selected,worker,a,s.sessionId))}
            a
        } finally { if(!inDraft)file.delete() }
    }
    private fun reloadImageUploads() {
        val account=mutable.value.account;val uploads=db.imageUploads(account)
        mutable.update {if(it.account==account)it.copy(imageUploads=uploads,attachmentVersion=it.attachmentVersion+1) else it}
    }
    private fun recoverImageUploads() {
        val s=mutable.value
        db.imageUploads(s.account).filter {it.phase=="uploading"}.forEach {u->
            if(u.session!=s.sessionId) {db.imageUpload(u.copy(phase="paused",error=""));reloadImageUploads()}
            else {startDeliveryService();scope.launch {preupload(u)}}
        }
    }
    fun retryImageUpload(worker:String,id:String) {
        val s=mutable.value
        db.imageUpload(imageCacheKey(s.account,s.selected,worker,id))?.takeIf {it.phase in listOf("failed","paused")}?.let {u->
            val next=u.copy(phase="uploading",session=s.sessionId,error="")
            db.imageUpload(next);reloadImageUploads();startDeliveryService();scope.launch {preupload(next)}
        }
    }
    private suspend fun preupload(upload:ImageUpload) {
        try {ensureImageUploaded(api,upload,false) {}}
        catch(e:CancellationException){throw e}
        catch(_:Exception){/* A durable per-image error is shown on the selected thumbnail. */}
    }
    /** Single-flight between preupload and Send. The upload ID survives failures,
     * navigation and process death; no talk.send exists before explicit Send. */
    private suspend fun ensureImageUploaded(a:HubApi,original:ImageUpload,delivery:Boolean,progress:(Long)->Unit):JSONObject =
        uploadLocks.getOrPut(original.key){Mutex()}.withLock {uploadBudget.withPermit {
            var u=db.imageUpload(original.key) ?: original
            fun checkCurrent() {
                check(current(a,u.account)&&mutable.value.authenticated&&mutable.value.sessionId==u.session) {"连接已变更，请继续上传"}
                check(delivery || db.imageUpload(u.key)?.phase!="removed") {"图片已移除"}
            }
            fun save(next:ImageUpload) {
                synchronized(db) {
                    if(!delivery&&db.imageUpload(u.key)?.phase=="removed")return
                    db.imageUpload(next);u=next
                }
                reloadImageUploads()
            }
            try {
                // Send/retry is explicit consent to resume under this session.
                if(delivery)u=u.copy(session=original.session)
                checkCurrent()
                if(canReuseImageUpload(u,System.currentTimeMillis())) {progress(u.file.size);return@withPermit JSONObject(u.attachment)}
                save(u.copy(phase="uploading",error=""))
                val generation=db.cacheGeneration(u.account)
                val attachment=upload(a,u.device,u.worker,u.file,check=::checkCurrent) {sent->
                    checkCurrent();save(u.copy(sent=sent));progress(sent)
                }
                checkCurrent()
                // Seed the same verified cache used by received images. Our own
                // freshly sent 50 MiB original must never be downloaded again.
                cacheLock.withLock {
                    checkCurrent()
                    if(generation==db.cacheGeneration(u.account)) {
                        val temp=imageStore.temporary()
                        try {
                            File(u.file.path).inputStream().use {input->temp.outputStream().use {input.copyTo(it,65536)}}
                            imageStore.save(u.account,u.device,u.worker,attachment.str("id"),temp,attachment)
                        } finally {temp.delete()}
                    }
                }
                save(u.copy(phase="ready",sent=u.file.size,attachment=attachment.toString(),error="",completedAt=System.currentTimeMillis()));attachment
            } catch(e:Exception) {
                save(u.copy(phase=if(current(a,u.account)&&mutable.value.sessionId==u.session) "failed" else "paused",error=safeError(e)))
                throw e
            }
        }}
    fun send(worker: String,text: String,mode: String=DEFAULT_CHAT_MODE,task: Boolean=false,project: String=""): Boolean {
        val s=mutable.value
        if(!s.writable) {val a=api;scope.launch{diag(a,s.account,s.selected,"send.prepare","NOT_WRITABLE",transition=false)}; mutable.update { it.copy(error="请等待工厂恢复连接后再发送") }; return false }
        val files=attachments(s.account,s.selected,worker)
        if((text.isBlank() && files.isEmpty()) || text.length>16000 || (task && files.isNotEmpty())) { mutable.update { it.copy(error="消息最多 16000 字；图片请使用对话发送") }; return false }
        val body=json("worker" to worker,"message" to text,"mode" to composeMode(mode))
        if(task) body.put("project",project) else body.put("attachmentIds",JSONArray())
        val envelope=HubApi.envelope(s.selected,if(task) "task.assign" else "talk.send",body)
        val d=Delivery(envelope.str("id"),s.account,s.selected,worker,envelope.toString(),"preparing","",System.currentTimeMillis(),JSONArray(files.map { it.toJson() }).toString())
        db.delivery(d); db.put("delivery-session:${d.id}",s.sessionId); db.put("draft:${conversationScope(s.account,s.selected,worker)}",""); db.put("files:${conversationScope(s.account,s.selected,worker)}","[]")
        reloadDeliveries(); reloadImageUploads(); startDeliveryService(); scope.launch { process(d,false) }; return true
    }
    private fun startDeliveryService() { runCatching { ContextCompat.startForegroundService(context,Intent(context,DeliveryService::class.java)) }.onFailure { mutable.update { it.copy(error="后台发送服务未启动，请暂时保持应用在前台") } } }
    /** Overlay voice must not select a chat, steal its draft/attachments, or
     * follow the currently selected device. Stable ID is persisted before POST. */
    suspend fun sendVoice(r:cn.oxfactory.mobile.preview.voice.VoiceRecipient,id:String,text:String):String = connectionLock.withLock {
        require(text.isNotBlank()&&text.length<=16000)
        cn.oxfactory.mobile.preview.voice.voiceRecipientProblem(mutable.value,r)?.let {throw IllegalStateException(it)}
        if(System.currentTimeMillis()-mutable.value.lastSync>45000)refreshNow(wait=true,visible=false)
        val s=mutable.value
        cn.oxfactory.mobile.preview.voice.voiceRecipientProblem(s,r)?.let {throw IllegalStateException(it)}
        require(System.currentTimeMillis()-s.lastSync<45000){"请等待工厂恢复连接"}
        val existing=db.deliveries(r.account).find {it.id==id}
        if(existing!=null) {
            require(existing.worker==r.worker&&existing.device==r.device&&existing.text==text){"发送记录不匹配"}
            return@withLock existing.id
        }
        val envelope=HubApi.envelope(r.device,"talk.send",json("worker" to r.worker,"message" to text,"mode" to "steer","attachmentIds" to JSONArray())).put("id",id)
        val d=Delivery(id,r.account,r.device,r.worker,envelope.toString(),"preparing","",System.currentTimeMillis())
        db.delivery(d);db.put("delivery-session:$id",s.sessionId);reloadDeliveries()
        // The explicitly enabled microphone overlay service already keeps the
        // process alive. Do not start another restricted FGS from the background.
        scope.launch {process(d,false)};id
    }
    private fun reloadDeliveries() { val account=mutable.value.account; mutable.update { it.copy(deliveries=db.deliveries(account)) } }
    private fun saveDelivery(d: Delivery) { db.delivery(d); if(d.account==mutable.value.account) reloadDeliveries() }
    private fun recoverDeliveries() { mutable.value.deliveries.filter { it.pending }.forEach { d -> scope.launch { process(d,true) } } }
    fun checkDelivery(id: String) { mutable.value.deliveries.find { it.id==id && it.phase=="uncertain" }?.let { d -> scope.launch { process(d,true) } } }
    fun dismissDelivery(id:String) {
        val d=mutable.value.deliveries.find {it.id==id&&!it.pending} ?: return
        db.put("delivery-hidden:${d.account}:${d.id}","true");reloadDeliveries()
    }
    fun retryDelivery(id:String) {
        val d=mutable.value.deliveries.find {it.id==id&&!it.hidden&&it.phase in listOf("uncertain","failed","upload_failed")} ?: return
        if(canResumeImageUpload(d)){resumeImageUpload(id);return}
        scope.launch {process(d,true,retry=true)}
    }
    fun resumeImageUpload(id:String)=scope.launch {
        mutable.value.deliveries.find {it.id==id && canResumeImageUpload(it)}?.let {process(it,true,resumeImages=true)}
    }
    private suspend fun process(original: Delivery,recovery: Boolean,resumeImages:Boolean=false,retry:Boolean=false) = deliveryLock.withLock {
        val a=api;var d=db.deliveries(original.account).find {it.id==original.id}?:return@withLock
        val attemptStarted=android.os.SystemClock.elapsedRealtime()
        var receiptSaved=false
        val s=mutable.value;val session=s.sessionId
        if(d.account!=mutable.value.account) return@withLock
        if(d.phase=="delivered") return@withLock
        if(d.hidden)return@withLock
        if(!resumeImages && !retry && (d.phase in listOf("upload_failed","failed") || d.phase=="uncertain" && !recovery))return@withLock
        if(resumeImages) {
            if(!canResumeImageUpload(d))return@withLock
            val device=s.devices.find {it.id==d.device}
            if(!s.authenticated || device?.online!=true || device.role !in listOf("owner","operator")) {
                mutable.update {it.copy(error="请先连接原工厂，再继续上传")};return@withLock
            }
            // Explicit user action may resume under a refreshed session of the
            // same scoped principal. No business POST exists in this phase.
            db.put("delivery-session:${d.id}",session)
            d=d.copy(phase="preparing",error="");saveDelivery(d);startDeliveryService()
        }
        if(db.get("delivery-session:${d.id}")!=session) { saveDelivery(d.copy(phase="uncertain",error="发送时的登录已变更"));if(retry)mutable.update {it.copy(error="登录已变更，请移除此条后重新发送")};return@withLock }
        if(recovery&&d.pending)startDeliveryService()
        try {
            if(retry) {
                if(!s.authenticated || s.devices.find {it.id==d.device}?.online!=true)throw HubFailure(503,"DEVICE_OFFLINE")
                d=d.copy(phase="submitting",error="");saveDelivery(d);startDeliveryService()
                // A genuine retry: reconcile first, then re-submit ONLY a missing
                // envelope with its original ID/body. Never mint another task ID.
                val result=a.retryOriginal(JSONObject(d.envelope))
                saveDelivery(d.copy(phase="delivered",result=result.toString(),error=""));receiptSaved=true
                if(current(a,d.account)){refreshNow();if(mutable.value.selected==d.device&&mutable.value.activeWorker==d.worker)loadWorker(d.worker,ConversationLoad.AFTER_SEND)}
                return@withLock
            }
            if(recovery && d.phase!="preparing") {
                val received=a.receipt(d.id); val result=a.awaitReceipt(received)
                saveDelivery(d.copy(phase="delivered",result=result.toString(),error="")); return@withLock
            }
            if(d.phase=="preparing") {
                val ids=mutableListOf<String>();val files=JSONArray(d.files).objects().map(LocalAttachment::from)
                val total=files.sumOf {it.size};var completed=0L
                for(file in files) {
                    ids.add(ensureImageUploaded(a,ImageUpload(d.account,d.device,d.worker,file,session),true) {sent->
                        d=d.copy(result=json("upload" to json("sent" to completed+sent,"total" to total)).toString());saveDelivery(d)
                    }.str("id"))
                    completed+=file.size
                }
                val envelope=JSONObject(d.envelope).put("createdAt",System.currentTimeMillis()); envelope.obj("body").put("attachmentIds",JSONArray(ids))
                if(envelope.str("action")=="task.assign") envelope.obj("body").remove("attachmentIds")
                d=d.copy(envelope=envelope.toString(),phase="submitting"); saveDelivery(d)
            }
            // Persisted before POST. A timeout never generates a second business ID.
            val accepted=a.submit(JSONObject(d.envelope)); d=d.copy(phase="accepted"); saveDelivery(d)
            val result=a.awaitReceipt(accepted); saveDelivery(d.copy(phase="delivered",result=result.toString(),error=""))
            receiptSaved=true
            if(current(a,d.account)) { refreshNow(); if(mutable.value.selected==d.device && mutable.value.activeWorker==d.worker) loadWorker(d.worker,ConversationLoad.AFTER_SEND) }
        } catch(e: Exception) {
            // A failed follow-up refresh cannot undo a durably saved receipt.
            if(receiptSaved)return@withLock
            if(d.id.startsWith("voice-"))android.util.Log.w("OxVoiceDelivery","phase=${d.phase}; kind=${e.javaClass.simpleName}; cause=${e.cause?.javaClass?.simpleName.orEmpty()}; hint=${when {e.message?.contains("unexpected end of stream")==true->"STALE_STREAM";e.message=="Canceled"->"CANCELED";e.message=="回执过大"->"RECEIPT_TOO_LARGE";else->"OTHER"}}; status=${(e as? HubFailure)?.status ?: 0}; code=${(e as? HubFailure)?.code?.takeIf {it.matches(Regex("[A-Z_]{1,64}"))}.orEmpty()}")
            val stage=when(d.phase){"preparing"->if(JSONArray(d.files).length()>0)"image.upload" else "send.prepare";"accepted"->"send.receipt";else->"send.submit"}
            diag(a,d.account,d.device,stage,diagnosticCode(e),(e as? HubFailure)?.status?:0,android.os.SystemClock.elapsedRealtime()-attemptStarted,operation=d.id,transition=false)
            saveDelivery(d.copy(phase=deliveryFailurePhase(d.phase,JSONArray(d.files).length()>0,e),error=safeError(e)))
            if(retry && current(a,d.account))mutable.update {it.copy(error=safeError(e))}
            if(e is HubFailure && e.status==401) fail(e,a)
        }
    }
    private suspend fun upload(a: HubApi,device:String,worker:String,file: LocalAttachment,check:()->Unit,progress:(Long)->Unit): JSONObject {
        check()
        val initial=a.command(device,"image.upload.start",json("worker" to worker,"uploadId" to file.id,"name" to file.name,"mimeType" to file.mime,"size" to file.size))
        var offset=initial.optLong("received",-1); require(initial.str("uploadId")==file.id && initial.optLong("size")==file.size && offset in 0..file.size)
        progress(offset)
        RandomAccessFile(file.path,"r").use { source ->
            require(source.length()==file.size); source.seek(offset)
            while(offset<file.size) {
                check()
                val buffer=ByteArray(minOf(2L*1024*1024,file.size-offset).toInt()); source.readFully(buffer)
                val result=a.command(device,"image.upload.part",json("worker" to worker,"uploadId" to file.id,"offset" to offset,"data" to Base64.encodeToString(buffer,Base64.NO_WRAP)))
                offset+=buffer.size; require(result.str("uploadId")==file.id && result.optLong("received")==offset && result.optLong("size")==file.size) { "图片分片回执异常" }
                progress(offset)
            }
        }
        check()
        val attachment=a.command(device,"image.upload.finish",json("worker" to worker,"uploadId" to file.id)).obj("attachment")
        require(attachment.str("id").isNotBlank() && attachment.optLong("size")==file.size && attachment.str("mimeType")==file.mime) { "图片保存回执异常" }
        return attachment
    }
    suspend fun readImagePreview(worker:String,attachment:JSONObject,device:String,allowOriginal:Boolean=false):Pair<File,String> = withContext(Dispatchers.IO) {
        val s=mutable.value;val a=api;val id=attachment.str("id")
        require(s.account.isNotBlank()&&device.isNotBlank()&&worker.isNotBlank()&&id.isNotBlank())
        val key=imageCacheKey(s.account,device,worker,id)
        // Explicit retry reads the authorized original instead of retrying a broken
        // remote thumbnail (or repeatedly decoding the same broken cached preview).
        if(allowOriginal)return@withContext readImage(worker,id,device,s.account)
        imageLocks.getOrPut("preview:$key"){Mutex()}.withLock {previewBudget.withPermit {
            fun checkCurrent(){require(current(a,s.account)) {"账号已切换"}}
            checkCurrent()
            val cached=cacheLock.withLock {previewStore.cached(s.account,device,worker,id) ?: imageStore.cached(s.account,device,worker,id)}
            checkCurrent();if(cached!=null)return@withPermit cached
            require(s.authenticated&&s.devices.any {it.id==device&&it.online}) {"连接后加载图片"}
            val supports=s.devices.find {it.id==device}?.snapshot?.arr("capabilities")?.let {caps->(0 until caps.length()).any {caps.optString(it)=="image-previews-v1"}}==true
            if(!supports) {
                require(allowOriginal || attachment.optLong("size") in 1..262144) {"点按加载图片"}
                return@withPermit readImage(worker,id,device,s.account)
            }
            val generation=db.cacheGeneration(s.account)
            val envelope=HubApi.envelope(device,"image.preview",json("worker" to worker,"attachmentId" to id))
            val result=try{a.awaitReceipt(a.submit(envelope),maxMillis=18_000)}catch(e:HubFailure){
                checkCurrent()
                if(e.code=="IMAGE_PREVIEW_UNAVAILABLE" && attachment.optLong("size") in 1..262144)
                    return@withPermit readImage(worker,id,device,s.account)
                throw e
            };checkCurrent()
            val original=result.obj("attachment");val preview=result.obj("preview")
            require(original.str("id")==id&&original.optLong("size") in 1..MAX_IMAGE_BYTES)
            require(preview.str("mimeType")=="image/webp"&&preview.optLong("size") in 1..163840 && preview.str("data").length<=218456)
            require(preview.optInt("width") in 1..768&&preview.optInt("height") in 1..768&&preview.str("sha256").matches(Regex("[a-f0-9]{64}")))
            val temp=previewStore.temporary()
            try {
                temp.writeBytes(Base64.decode(preview.str("data"),Base64.NO_WRAP))
                val saved=cacheLock.withLock {
                    checkCurrent();require(generation==db.cacheGeneration(s.account)) {"缓存已清除"}
                    previewStore.save(s.account,device,worker,id,temp,json("id" to id,"mimeType" to preview.str("mimeType"),"size" to preview.optLong("size"),"sha256" to preview.str("sha256")))
                }
                scope.launch {if(current(a,s.account))a.acknowledgeImage(envelope.str("id"))}
                saved
            } finally {temp.delete()}
        }}
    }
    suspend fun readImage(worker: String,id: String,device:String?=null,expectedAccount:String=mutable.value.account): Pair<File,String> = withContext(Dispatchers.IO) {
        val s=mutable.value; val a=api
        val source=device ?: s.selected
        require(s.account==expectedAccount&&s.account.isNotBlank()&&source.isNotBlank()&&worker.isNotBlank()&&id.isNotBlank()) {"请先选择工厂和员工"}
        val key=imageCacheKey(s.account,source,worker,id)
        imageLocks.getOrPut(key){Mutex()}.withLock {
            fun stillCurrent()=current(a,s.account)&&(device!=null || mutable.value.selected==s.selected)
            val cached=cacheLock.withLock {
                if(!stillCurrent())null else imageStore.cached(s.account,source,worker,id) ?: run {
                    if(!imageStore.legacyFile(s.account,source,id).isFile)null else {
                        val messages=db.entries(conversationScope(s.account,source,worker)).flatMap {entry->runCatching {JSONArray(entry.attachments).objects()}.getOrDefault(emptyList())}
                        val deliveries=db.deliveries(s.account).filter {it.device==source&&it.worker==worker}.flatMap {d->runCatching {JSONObject(d.result).obj("request").arr("attachments").objects()}.getOrDefault(emptyList())}
                        (messages+deliveries).firstOrNull {it.str("id")==id}?.let {imageStore.adoptLegacy(s.account,source,worker,id,it)}
                    }
                }
            }
            require(stillCurrent()) {"工厂已切换，请重新打开图片"}
            if(cached!=null)return@withContext cached
            require(s.authenticated&&s.devices.any {it.id==source && it.online}) {"图片尚未保存，连接后再打开"}
            val generation=db.cacheGeneration(s.account)
            val temp=imageStore.temporary(); val readId=UUID.randomUUID().toString(); var offset=0L; var meta=JSONObject();var lastCommand=""
            try {
                temp.outputStream().use { out -> do {
                    ensureActive();require(stillCurrent()) {"工厂已切换，请重新打开图片"}
                    val envelope=HubApi.envelope(source,"image.read.part",json("worker" to worker,"attachmentId" to id,"readId" to readId,"offset" to offset))
                    lastCommand=envelope.str("id")
                    val result=a.awaitReceipt(a.submit(envelope))
                    require(stillCurrent()); val next=result.obj("attachment"); val size=next.optLong("size")
                    require(next.str("id")==id && size in 1..MAX_IMAGE_BYTES && next.str("mimeType") in IMAGE_MIME_TYPES && result.optLong("offset",-1)==offset)
                    if(offset==0L&&imageStore.legacyFile(s.account,source,id).isFile) {
                        val migrated=cacheLock.withLock {
                            require(stillCurrent()&&generation==db.cacheGeneration(s.account)) {"缓存或工厂已变更，请重新打开图片"}
                            imageStore.adoptLegacy(s.account,source,worker,id,next)
                        }
                        // Old message projections may omit SHA. Authenticate just
                        // one chunk to obtain it, then reuse verified legacy bytes.
                        if(migrated!=null)return@withContext migrated
                    }
                    if(offset>0) require(listOf("id","size","sha256","mimeType").all { next.str(it)==meta.str(it) })
                    val encoded=result.str("data"); require(encoded.length<=2796204)
                    val bytes=Base64.decode(encoded,Base64.NO_WRAP); require(bytes.size.toLong()==minOf(2L*1024*1024,size-offset))
                    out.write(bytes); offset+=bytes.size; meta=next
                } while(offset<meta.optLong("size")) }
                val saved=cacheLock.withLock {
                    ensureActive();require(stillCurrent()) {"工厂已切换，请重新打开图片"}
                    require(generation==db.cacheGeneration(s.account)) {"缓存已清除，请重新打开图片"}
                    imageStore.save(s.account,source,worker,id,temp,meta)
                }
                scope.launch {if(current(a,s.account))a.acknowledgeImage(lastCommand)}
                saved
            } finally { temp.delete() }
        }
    }
    fun fullReply(entry: MessageEntry,worker:String?=null,device:String?=null) = scope.launch {
        val s=mutable.value; val a=api
        val source=device ?: s.selected;val recipient=worker ?: s.activeWorker
        try {
            require(source.isNotBlank() && recipient.isNotBlank() && entry.jobId.isNotBlank())
            val generation=db.cacheGeneration(s.account)
            val result=a.command(source,"job.detail",json("jobId" to entry.jobId)); if(!current(a,s.account)) return@launch
            require(result.obj("job").str("id")==entry.jobId && result.obj("job").str("worker")==recipient) {"回复与该员工不匹配"}
            val full=fullReplyEntry(entry,result)
            cacheLock.withLock {
                val key=conversationScope(s.account,source,recipient)
                if(!db.mergeScoped(s.account,key,listOf(full),generation))return@launch
                if(current(a,s.account) && mutable.value.selected==source && mutable.value.activeWorker==recipient) {
                    val changed=db.canonical(key,listOf(full))
                    mutable.update { if(it.selected==source && it.activeWorker==recipient && it.account==s.account)
                        it.copy(messages=appendWindow(it.messages,changed))else it }
                }
            }
        } catch(e: Exception) { fail(e,a) }
    }
    /** Read a single delivery without navigating the main chat, marking another
     * worker read, resending a command, or crossing account/device cache scopes. */
    suspend fun readDeliveryConversation(d:Delivery,refresh:Boolean=false):DeliveryConversation = withContext(Dispatchers.IO) {
        val s=mutable.value;val a=api
        require(d.account==s.account && d.device.isNotBlank() && d.worker.isNotBlank()) {"请回到发送时的账号"}
        val key=conversationScope(d.account,d.device,d.worker)
        fun selected()=current(a,d.account)
        fun cached()=deliveryConversation(d,db.entries(key))
        if(!refresh || !s.authenticated || s.devices.none {it.id==d.device && it.online})return@withContext cached()
        detailLocks.getOrPut(key){Mutex()}.withLock {
            require(selected()) {"账号已切换"}
            val generation=db.cacheGeneration(d.account)
            suspend fun merge(rows:List<MessageEntry>)=cacheLock.withLock {
                require(selected()) {"账号已切换"}
                require(db.mergeScoped(d.account,key,rows,generation)) {"缓存已清除，请重新打开记录"}
                val changed=db.canonical(key,rows)
                mutable.update {if(it.account==d.account && it.selected==d.device && it.activeWorker==d.worker)it.copy(messages=appendWindow(it.messages,changed)) else it}
            }
            val detail=a.command(d.device,"worker.detail",json("worker" to d.worker,"preview" to true))
            require(selected()) {"账号已切换"}
            merge(detailEntries(detail,preview=true))
            val thread=cached()
            if(thread.replyJobId.isNotBlank()) {
                val result=a.command(d.device,"job.detail",json("jobId" to thread.replyJobId))
                val job=result.obj("job")
                require(job.str("id")==thread.replyJobId && job.str("worker")==d.worker) {"回复与该记录不匹配"}
                val before=db.entries(key).firstOrNull {it.kind=="reply" && it.jobId==thread.replyJobId}
                    ?: MessageEntry("job:${thread.replyJobId}","",0,jobId=thread.replyJobId)
                val events=JSONObject(job.toString()).put("publicConversation",result.arr("publicConversation"))
                merge(publicMessageEntries(events)+fullReplyEntry(before,result))
            }
            require(selected()) {"账号已切换"}
            cached()
        }
    }
    internal fun sessionsFor(target:SessionTarget):PhoneSessions {
        val a=api
        fun verify(requireOnline:Boolean){
            val s=mutable.value
            if(a!==api || SessionTarget.from(s)!=target || !s.authenticated || s.loginRequired || s.device?.role!="owner")throw HubFailure(403,"SESSION_SCOPE_DENIED")
            if(!s.device!!.desktopSessions)throw HubFailure(409,"SESSION_UNSUPPORTED")
            if(requireOnline && !s.device!!.online)throw HubFailure(503,"DEVICE_OFFLINE")
        }
        return PhoneSessions(
            request={method,body->withContext(Dispatchers.IO){
                verify(true)
                val generation=db.cacheGeneration(target.account)
                val key=target.pageKey(method,body)
                val mutation=method in setOf("create","branch","send")
                val intent=if(mutation)target.intentKey(method,body) else ""
                val op=if(mutation)db.sessionOperation(intent) else ""
                val payload=JSONObject(body.toString()).apply{if(mutation)put("operationId",op)}
                val result=a.command(target.device,"session.$method",payload)
                verify(false)
                if(key!=null)db.cacheSessionPage(target.account,generation,key,result.toString())
                if(mutation)db.finishSessionOperation(intent,op)
                result
            }},
            cached={method,body->withContext(Dispatchers.IO){
                verify(false)
                val value=target.pageKey(method,body)?.let {db.get(it)}
                val result=value?.takeIf{it.isNotBlank()}?.let(::JSONObject)
                verify(false);result
            }}
        )
    }

    /** Explicit account-quota section only; never called by the directory/employee polling loop. */
    fun accountQuota(manual:Boolean=false):Job {
        val s=mutable.value;val a=api;val key=quotaKey(s.account,s.selected)
        fun same(v:HubUiState)=a===api && v.account==s.account && v.sessionId==s.sessionId && v.selected==s.selected
        fun publish(report:QuotaReport?,notice:String="",loading:Boolean=false)=mutable.update{v->
            if(same(v))v.copy(quota=QuotaPanelState(key,report,loading,notice))else v
        }
        return scope.launch {
            if(s.account.isBlank()||s.selected.isBlank()||s.device==null){publish(null,if(s.loginRequired)"auth" else "noDevice");return@launch}
            // No old data after a pairing denial, even if this device had a valid local cache.
            fun deny(why:String){db.put(key,"");publish(null,why)}
            if(s.loginRequired){deny("auth");return@launch}
            if(s.device?.role !in listOf("viewer","operator","owner")){deny("denied");return@launch}
            val saved=runCatching{JSONObject(db.get(key))}.getOrNull()
            val report=runCatching{QuotaReport.parse(saved!!.getJSONObject("report"),stored=true)}.getOrNull()
            if(!s.authenticated||s.device?.online!=true){publish(report,"offline");return@launch}
            if(s.device?.accountQuota!=true){publish(report,"unsupported");return@launch}
            val guard=key+":"+s.sessionId;if(!quotaFlights.add(guard))return@launch
            try{
                if(!same(mutable.value))return@launch
                val generation=db.cacheGeneration(s.account)
                val now=System.currentTimeMillis()
                if(report!=null && quotaFresh(saved?.optLong("savedAt")?:0,now,manual) && (!manual || quotaFresh(report.checked,now,true))){publish(report);return@launch}
                if(quotaFresh(quotaFailures[key]?:0,now,true)){publish(report,"failed");return@launch}
                publish(report,loading=true)
                val result=QuotaReport.parse(a.command(s.selected,"usage.read",json("section" to "accountQuota","refresh" to manual))).withHistory(report)
                val latest=mutable.value
                if(same(latest)&&latest.authenticated&&!latest.loginRequired&&latest.device?.role in listOf("viewer","operator","owner")){
                    cacheLock.withLock{
                        if(same(mutable.value)&&db.cacheGeneration(s.account)==generation) {
                            db.put(key,json("savedAt" to System.currentTimeMillis(),"report" to JSONObject(result.serialize())).toString())
                            quotaFailures.remove(key);publish(result)
                        }
                    }
                }
            }catch(e:CancellationException){throw e}
            catch(e:Exception){
                if(!same(mutable.value))return@launch
                val h=e as? HubFailure
                when{
                    h?.status==401->{deny("auth");fail(h,a)}
                    h?.status==403 || h?.code in setOf("LOCAL_GRANT_DENIED","COMMAND_NOT_AUTHORIZED","DEVICE_SCOPE_DENIED","ROLE_DENIED")->deny("denied")
                    h?.code in setOf("ACCOUNT_QUOTA_UNSUPPORTED","UNKNOWN_FIELD","UNKNOWN_ACTION")->publish(report,"unsupported")
                    else->{quotaFailures[key]=System.currentTimeMillis();publish(report,if(h?.code=="DEVICE_OFFLINE")"offline" else "failed")}
                }
            }finally{quotaFlights.remove(guard)}
        }
    }
    fun usage(days: Int=7,force: Boolean=false):Job {
        require(days in listOf(7,30))
        val ticket=usageRequest.incrementAndGet(); val s=mutable.value; val a=api
        val key=usageCacheKey(s.account,s.selected,days,s.device?.snapshot?.str("usageDate").orEmpty())
        fun selected()=ticket==usageRequest.get() && current(a,s.account) && mutable.value.selected==s.selected
        return scope.launch {
            val cached=runCatching {JSONObject(db.get(key))}.getOrNull() ?: s.device?.let(::snapshotUsage)
            if(selected()) mutable.update { it.copy(usage=cached,usageLoading=false) }
            if(!s.authenticated || s.device?.online!=true)return@launch
            // Retain only the latest requested range after a slow scan. Repeated taps
            // cannot send parallel commands or allow an old device to replace this UI.
            usageLock.withLock {
                if(!selected())return@withLock
                val fresh=runCatching {JSONObject(db.get(key))}.getOrNull()
                if(!force && fresh!=null && usageCacheFresh(db.get("$key:savedAt").toLongOrNull()?:0,System.currentTimeMillis())) {
                    mutable.update {it.copy(usage=fresh)};return@withLock
                }
                try {
                    mutable.update { it.copy(usageLoading=true) }
                    val data=a.command(s.selected,"usage.read",json("days" to days))
                    if(!current(a,s.account))return@withLock
                    db.put(key,data.toString());db.put("$key:savedAt",System.currentTimeMillis().toString())
                    if(selected())mutable.update { it.copy(usage=data) }
                } catch(e:CancellationException) {throw e}
                catch(e:Exception) {if(selected())fail(e,a)}
                finally {if(selected())mutable.update {it.copy(usageLoading=false)}}
            }
        }
    }
    suspend fun project(id: String,device:String=mutable.value.selected): JSONObject = api.command(device,"project.detail",json("projectId" to id))
    suspend fun projectDoc(project: String,ref: String,device:String=mutable.value.selected): JSONObject =
        api.command(device,"project.doc",json("projectId" to project,"ref" to ref))
    fun theme(value: String) { prefs.edit().putString("theme",value).apply(); mutable.update { it.copy(theme=value) } }
    fun reduceMotion(value: Boolean) { prefs.edit().putBoolean("reduce-motion",value).apply(); mutable.update { it.copy(reduceMotion=value) } }
    fun chatFont(value: ChatFont) { prefs.edit().putString("chat-font",value.id).apply(); mutable.update { it.copy(chatFont=value) } }
    fun clearCache():Job {
        val s=mutable.value
        return scope.launch { cacheLock.withLock {
            if(s.account.isBlank())return@withLock
            val legacy=s.devices.flatMap {device->device.workers.flatMap {worker->
                db.entries(conversationScope(s.account,device.id,worker.id)).flatMap {entry->runCatching {JSONArray(entry.attachments).objects().map {device.id to it.str("id")}}.getOrDefault(emptyList())}
            }}+db.deliveries(s.account).flatMap {d->runCatching {JSONObject(d.result).obj("request").arr("attachments").objects().map {d.device to it.str("id")}}.getOrDefault(emptyList())}
            db.clearMessages(s.account,s.devices).forEach {key->previewRecords.remove(key);detailVersions.remove(key);readRevisions.remove(key);readOverrides.remove(key)}
            try {
                imageStore.clear(s.account)
                previewStore.clear(s.account)
                (context.applicationContext as? OxApplication)?.phoneControl?.frames?.clear("${s.endpoint}|${s.sessionId}",s.devices.map{it.id})
                DecodedImages.clear();ViewerImages.clear()
                legacy.filter {it.first.isNotBlank()&&it.second.isNotBlank()}.distinct().forEach {(device,id)->imageStore.clearLegacy(s.account,device,id)}
            } catch(_:Exception) {
                mutable.update {if(it.account==s.account)it.copy(error="图片缓存未完全清除，请重试") else it}
            }
            mutable.update {if(it.account==s.account)it.copy(messages=emptyList(),history=ChatHistory(visit=visitIds.incrementAndGet()),quota=QuotaPanelState(),loadingWorker=false,imageCacheVersion=it.imageCacheVersion+1) else it}
        } }
    }
    fun replyDesktopApproval(deviceId: String, requestId: String, allow: Boolean, onDone: (String) -> Unit = {}) {
        val s = mutable.value
        val a = api
        if(!s.authenticated || requestId.isBlank() || s.selected!=deviceId || s.activeApproval()?.requestId!=requestId) {
            syncWake.trySend(Unit);onDone("该授权已变化，正在刷新");return
        }
        while(true) {
            val cur=mutable.value
            if(!current(a,s.account)||cur.sessionId!=s.sessionId||cur.selected!=deviceId || requestId in cur.resolvingApprovals)return
            if(mutable.compareAndSet(cur,cur.copy(resolvingApprovals=cur.resolvingApprovals+requestId)))break
        }
        scope.launch {
            val feedback = try {
                val res = a.command(deviceId, "desktop.approval.reply", json("requestId" to requestId, "allow" to allow))
                val resolved=approvalResult(res,requestId,allow)
                mutable.update {
                    if (current(a, s.account)) it.copy(dismissedApprovals = (it.dismissedApprovals + requestId).toList().takeLast(32).toSet()) else it
                }
                if (resolved) {
                    if (allow) "电脑已确认本次允许" else "电脑已确认本次拒绝"
                } else {
                    "该确认已在电脑端处理或超时"
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                "未确认电脑是否收到，请查看最新状态。"+safeError(e)
            } finally {
                mutable.update { if(current(a,s.account)) it.copy(resolvingApprovals = it.resolvingApprovals - requestId) else it }
                syncWake.trySend(Unit)
            }
            withContext(Dispatchers.Main) { if(current(a,s.account))onDone(feedback) }
        }
    }
    fun dismissError() { mutable.update { it.copy(error="") } }
    private fun fail(e: Exception,a: HubApi=api) { if(current(a)) mutable.update { it.copy(error=safeError(e),authenticated=if(e is HubFailure && e.status==401) false else it.authenticated,loginRequired=it.loginRequired || e is HubFailure && e.status==401) } }
}
fun safeError(e: Exception): String = when(e) {
    is HubFailure -> e.message.orEmpty()
    is javax.net.ssl.SSLException -> "无法验证中转证书；局域网入口需先安装可信证书"
    is IllegalArgumentException -> e.message?.take(120) ?: "参数无效"
    else -> "网络暂时不可用，已保存的消息仍可查看"
}
