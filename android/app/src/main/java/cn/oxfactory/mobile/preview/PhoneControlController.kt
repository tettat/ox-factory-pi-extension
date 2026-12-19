package cn.oxfactory.mobile.preview

import android.Manifest
import android.app.*
import android.content.*
import android.content.pm.PackageManager
import android.os.*
import androidx.core.content.ContextCompat
import androidx.core.app.NotificationCompat
import cn.oxfactory.phonecontrol.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import org.json.*

/** Host intent survives transient failures; authentication and actual readiness stay separate. */
class PhoneControlController(private val context:Context) {
    val client=PhoneControlClient(context)
    private val prefs=context.getSharedPreferences("phone-control-v1",Context.MODE_PRIVATE)
    private val intent=PhoneControlIntent({prefs.getBoolean("enabled:${toolHash(it)}",false)},{k,v->check(prefs.edit().putBoolean("enabled:${toolHash(k)}",v).commit())},prefs.getString("last-scope","").orEmpty())
    private val enabledMutable=MutableStateFlow(intent.enabled);val enabled=enabledMutable.asStateFlow()
    private val issueMutable=MutableStateFlow("");val issue=issueMutable.asStateFlow()
    private val scope=CoroutineScope(SupervisorJob()+Dispatchers.Main.immediate)
    private val allowedMutable=MutableStateFlow(prefs.getStringSet("apps",emptySet())!!.toSet());val allowed=allowedMutable.asStateFlow()
    private val computersMutable=MutableStateFlow<Set<String>>(emptySet());val computers=computersMutable.asStateFlow()
    private val remoteMutable=MutableStateFlow(false);val remoteReady=remoteMutable.asStateFlow()
    private var binding="";private var foreground=false;private var serviceRunning=false;private var starting=false
    internal val frames=PhoneControlFrames(java.io.File(context.noBackupFilesDir,"phone-control-frames"))
    internal fun currentBinding()=binding
    init {scope.launch{client.state.collect{s->if(s.phase!=ControlPhase.READY)remoteMutable.value=false}}}
    fun bind(key:String){
        if(binding!=key){client.disable();remoteMutable.value=false;binding=key;intent.bind(key);enabledMutable.value=intent.enabled
            if(key.isNotBlank()) {check(prefs.edit().putString("last-scope",key).commit());computersMutable.value=prefs.getStringSet("computers:${toolHash(key)}",emptySet())!!.toSet()}
            else computersMutable.value=emptySet()
        }
        recover()
    }
    fun apps(values:Set<String>){val next=values.take(20).toSet();if(next==allowed.value)return;check(prefs.edit().putStringSet("apps",next).commit());allowedMutable.value=next;remoteMutable.value=false;recover()}
    fun computers(values:Set<String>){if(binding.isBlank())return;val next=values.take(10).toSet();if(next==computers.value)return;remoteMutable.value=false;check(prefs.edit().putStringSet("computers:${toolHash(binding)}",next).commit());computersMutable.value=next}
    fun enable(){intent.choose(true);enabledMutable.value=intent.enabled;recover()}
    fun disable(){intent.choose(false);enabledMutable.value=false;remoteMutable.value=false;issueMutable.value="";client.disable();context.stopService(Intent(context,PhoneControlService::class.java))}
    fun foreground(value:Boolean){foreground=value;if(value)recover()}
    fun refresh(){recover();client.refresh()}
    private fun notificationsAllowed()=Build.VERSION.SDK_INT<33||ContextCompat.checkSelfPermission(context,Manifest.permission.POST_NOTIFICATIONS)==PackageManager.PERMISSION_GRANTED
    private fun recover(){
        if(!intent.mayConnect()){client.disable();remoteMutable.value=false;issueMutable.value=if(intent.enabled)"连接工厂后自动恢复" else "";if(!intent.enabled)context.stopService(Intent(context,PhoneControlService::class.java));return}
        if(!notificationsAllowed()){issueMutable.value="请允许通知后恢复连接";client.disable();remoteMutable.value=false;context.stopService(Intent(context,PhoneControlService::class.java));return}
        if(serviceRunning){issueMutable.value="";client.enable(allowed.value);return}
        if(starting)return
        if(!foreground){issueMutable.value="返回 App 后恢复连接";return}
        starting=true
        runCatching{ContextCompat.startForegroundService(context,Intent(context,PhoneControlService::class.java))}.onFailure{starting=false;issueMutable.value="暂时无法保持后台连接，返回 App 后重试"}
    }
    fun serviceStarted(){starting=false;serviceRunning=true;recover()}
    fun serviceStopped(){starting=false;serviceRunning=false;remoteMutable.value=false;client.disable();if(enabled.value&&foreground)scope.launch{delay(1500);recover()}}
    fun markRemote(connected:Boolean){remoteMutable.value=connected&&ready()}
    fun ready()=intent.mayConnect()&&client.state.value.phase==ControlPhase.READY
    fun remoteConfig()=JSONObject().put("enabled",ready()&&computers.value.isNotEmpty()).put("allowedDeviceIds",JSONArray(computers.value.toList()))
    suspend fun local(action:String,body:JSONObject=JSONObject())=client.call("local",action,body)
}

/** Visible opt-in lifetime. System recreation can restore intent; explicit stop cannot. No boot receiver. */
class PhoneControlService:Service() {
    private val control get()=(application as OxApplication).phoneControl
    override fun onBind(intent:Intent?):IBinder?=null
    override fun onCreate(){
        super.onCreate()
        getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel("phone-control","手机控制",NotificationManager.IMPORTANCE_LOW))
        val launch=PendingIntent.getActivity(this,71,Intent(this,AppActivity::class.java),PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val stop=PendingIntent.getService(this,72,Intent(this,PhoneControlService::class.java).setAction("stop"),PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        startForeground(71,NotificationCompat.Builder(this,"phone-control").setSmallIcon(R.drawable.ic_factory).setContentTitle("手机控制已开启").setContentText("仅允许已选应用和电脑 · 断线自动重连").setContentIntent(launch).addAction(0,"关闭",stop).setOngoing(true).setOnlyAlertOnce(true).build())
    }
    override fun onStartCommand(intent:Intent?,flags:Int,startId:Int):Int {
        if(intent?.action=="stop"){control.disable();stopSelf();return START_NOT_STICKY}
        (application as OxApplication).deviceTools // restore only after normal Hub authentication, even on sticky recreation
        if(!control.enabled.value){stopSelf();return START_NOT_STICKY}
        control.serviceStarted();return START_STICKY
    }
    override fun onDestroy(){control.serviceStopped();super.onDestroy()}
}
