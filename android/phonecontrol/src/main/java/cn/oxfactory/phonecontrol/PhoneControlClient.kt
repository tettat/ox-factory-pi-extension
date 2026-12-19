package cn.oxfactory.phonecontrol

import android.content.*
import android.content.pm.PackageManager
import android.os.Build
import android.os.IBinder
import android.os.RemoteException
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import org.json.*
import rikka.shizuku.Shizuku
import java.util.UUID

enum class ControlPhase { OFF, MISSING, ACTIVATE, AUTHORIZE, CONNECTING, READY, LOST, ERROR }
data class ControlState(val phase:ControlPhase=ControlPhase.OFF,val error:String="",val pid:Int?=null,val actions:Set<String> = emptySet(),val workspaceAvailable:Boolean=false,val workspaceUnavailable:String="")

/** Reconnect transport only. Permission prompts remain explicit; calls are NEVER replayed. */
class PhoneControlClient(private val context:Context) {
    private val scope=CoroutineScope(SupervisorJob()+Dispatchers.Main.immediate)
    private val mutable=MutableStateFlow(ControlState());val state=mutable.asStateFlow()
    @Volatile private var wanted=false
    @Volatile private var revision=0L
    @Volatile private var binding:Binding?=null
    private var packages:Set<String> = emptySet()
    private var watchdog:Job?=null;private var closing:Job?=null;private var retry:Job?=null;private var timeout:Job?=null
    private var attempts=0
    private inner class Binding(val generation:Long):ServiceConnection {
        val args=Shizuku.UserServiceArgs(ComponentName(context.packageName,ControlAgent::class.java.name)).tag("phone-control-"+UUID.randomUUID()).processNameSuffix("phone_control").daemon(false).version(1)
        @Volatile var remote:IPhoneControl?=null
        var binder:IBinder?=null
        val death=IBinder.DeathRecipient {scope.launch {if(binding===this@Binding)lost()}}
        override fun onServiceConnected(name:ComponentName,binder:IBinder) {
            if(!wanted||binding!==this||generation!=revision)return
            this.binder=binder
            val service=IPhoneControl.Stub.asInterface(binder);remote=service
            scope.launch {
                try {
                    binder.linkToDeath(death,0)
                    val result=withContext(Dispatchers.IO){JSONObject(service.configure(JSONObject().put("packages",JSONArray(packages.toList())).toString()))}
                    if(!wanted||binding!==this@Binding||generation!=revision)return@launch
                    check(result.optBoolean("ok")&&result.optBoolean("enabled"))
                    val actions=result.getJSONArray("actions").let {a->(0 until a.length()).map{a.getString(it)}.filter{it in ControlContract.ACTIONS}.toSet()}
                    timeout?.cancel();attempts=0
                    mutable.value=ControlState(ControlPhase.READY,pid=result.getInt("pid"),actions=actions,workspaceAvailable=result.optBoolean("workspaceAvailable"),workspaceUnavailable=result.optString("workspaceUnavailable"))
                    watchdog?.cancel();watchdog=scope.launch {
                        while(isActive&&wanted&&binding===this@Binding&&generation==revision){
                            delay(15000)
                            if(!granted()||!binder.isBinderAlive){lost();break}
                            try{withContext(Dispatchers.IO){service.heartbeat()}}catch(_:Exception){if(binding===this@Binding)lost();break}
                        }
                    }
                } catch(e:CancellationException){throw e} catch(_:Exception){if(binding===this@Binding&&generation==revision)lost()}
            }
        }
        override fun onServiceDisconnected(name:ComponentName){scope.launch{if(binding===this@Binding)lost()}}
        override fun onBindingDied(name:ComponentName){scope.launch{if(binding===this@Binding)lost()}}
        override fun onNullBinding(name:ComponentName){scope.launch{if(binding===this@Binding)lost()}}
    }
    private fun granted()=runCatching{Shizuku.checkSelfPermission()==PackageManager.PERMISSION_GRANTED}.getOrDefault(false)
    private val received=Shizuku.OnBinderReceivedListener {scope.launch{if(wanted)refresh()}}
    private val dead=Shizuku.OnBinderDeadListener {scope.launch{if(wanted)lost()}}
    private val permission=Shizuku.OnRequestPermissionResultListener {request,result->scope.launch{
        if(request==782&&wanted){if(result==PackageManager.PERMISSION_GRANTED)refresh()else{mutable.value=ControlState(ControlPhase.AUTHORIZE,"未获授权");schedule()}}
    }}
    init {Shizuku.addBinderReceivedListenerSticky(received);Shizuku.addBinderDeadListener(dead);Shizuku.addRequestPermissionResultListener(permission)}
    fun availableApps():List<Pair<String,String>> = context.packageManager.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER),0).filter{it.activityInfo.packageName!=context.packageName}.map{it.activityInfo.packageName to it.loadLabel(context.packageManager).toString()}.distinctBy{it.first}.sortedBy{it.second}
    fun enable(allowed:Set<String>){
        if(wanted&&packages==allowed){refresh();return}
        stopRemote();packages=allowed.toSet();wanted=true;revision++;attempts=0;mutable.value=ControlState(ControlPhase.LOST);refresh()
    }
    private fun schedule(){if(!wanted||retry?.isActive==true)return;val generation=revision;retry=scope.launch{delay(ControlRecovery.delay(attempts++));retry=null;if(wanted&&revision==generation)refresh()}}
    fun refresh(){
        retry?.cancel();retry=null
        val binderAlive=runCatching{Shizuku.pingBinder()}.getOrDefault(false)
        val step=ControlRecovery.step(wanted,Build.VERSION.SDK_INT>=30,runCatching{context.packageManager.getApplicationInfo("moe.shizuku.privileged.api",0)}.isSuccess,binderAlive,runCatching{binderAlive&&Shizuku.getUid()==2000}.getOrDefault(false),granted(),mutable.value.phase==ControlPhase.READY&&binding?.binder?.isBinderAlive==true,mutable.value.phase==ControlPhase.CONNECTING)
        when(step){
            ControlRecovery.Step.OFF->return
            ControlRecovery.Step.READY,ControlRecovery.Step.BINDING->return
            ControlRecovery.Step.BIND->{if(binding!=null){revision++;stopRemote()};bind();return}
            else->{if(binding!=null){revision++;stopRemote()};mutable.value=when(step){
                ControlRecovery.Step.UNSUPPORTED->ControlState(ControlPhase.ERROR,"手机控制需要 Android 11 或更新系统")
                ControlRecovery.Step.INSTALL->ControlState(ControlPhase.MISSING)
                ControlRecovery.Step.ACTIVATE->ControlState(ControlPhase.ACTIVATE,"等待 Shizuku 启动")
                ControlRecovery.Step.SHELL_REQUIRED->ControlState(ControlPhase.ERROR,"请选择 USB 或无线调试模式")
                else->ControlState(ControlPhase.AUTHORIZE)
            }}
        }
        // Poll local prerequisites slowly; never trigger a permission dialog in the background.
        schedule()
    }
    fun authorize(){refresh();if(wanted&&mutable.value.phase==ControlPhase.AUTHORIZE)Shizuku.requestPermission(782)}
    private fun bind(){
        if(!wanted||binding!=null)return
        mutable.value=ControlState(ControlPhase.CONNECTING);val generation=revision
        scope.launch {
            closing?.join();if(!wanted||revision!=generation)return@launch
            val next=Binding(generation);binding=next
            timeout?.cancel();timeout=scope.launch{delay(20000);if(binding===next&&mutable.value.phase==ControlPhase.CONNECTING)lost()}
            try{Shizuku.bindUserService(next.args,next)}catch(_:Exception){if(binding===next)lost()}
        }
    }
    private fun lost(){revision++;stopRemote();if(wanted){mutable.value=ControlState(ControlPhase.LOST,"正在重新连接");schedule()}}
    private fun stopRemote(){
        watchdog?.cancel();timeout?.cancel();retry?.cancel();retry=null
        val old=binding;binding=null
        if(old!=null){val previous=closing;closing=scope.launch(Dispatchers.IO){previous?.join();runCatching{old.binder?.unlinkToDeath(old.death,0)};runCatching{old.remote?.close()};runCatching{Shizuku.unbindUserService(old.args,old,true)}}}
    }
    fun disable(){wanted=false;revision++;stopRemote();mutable.value=ControlState()}
    suspend fun call(owner:String,action:String,body:JSONObject=JSONObject(),operationId:String="control_"+UUID.randomUUID().toString().replace("-",""),createdAt:Long=System.currentTimeMillis()):JSONObject {
        val generation=revision;val connection=binding;val service=connection?.remote?:throw IllegalStateException("CONTROL_DISABLED")
        check(wanted&&mutable.value.phase==ControlPhase.READY);require(action in mutable.value.actions){mutable.value.workspaceUnavailable.ifBlank{"UNSUPPORTED_ACTION"}}
        val request=JSONObject().put("operationId",operationId).put("createdAt",createdAt).put("owner",owner).put("action",action).put("body",body)
        val result=try{withContext(Dispatchers.IO){JSONObject(service.call(request.toString()))}}catch(e:RemoteException){withContext(Dispatchers.Main.immediate){if(binding===connection)lost()};throw e}
        if(generation!=revision||!wanted)throw IllegalStateException("CONTROL_DISABLED")
        return result
    }
}
