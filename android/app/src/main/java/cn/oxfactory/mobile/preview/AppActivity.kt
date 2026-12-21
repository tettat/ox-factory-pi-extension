package cn.oxfactory.mobile.preview

import android.app.*
import android.content.Intent
import android.os.Bundle
import android.os.IBinder
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.core.app.NotificationCompat
import androidx.core.view.WindowCompat
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.collectLatest
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle

class OxApplication : Application() {
    val repository by lazy { HubRepository(this) }
    val phoneControl by lazy { PhoneControlController(this) }
    val deviceTools by lazy { DeviceToolsController(this,repository,phoneControl) }
    val voiceBubble by lazy { cn.oxfactory.mobile.preview.voice.VoiceBubbleController(this,repository) }
    override fun onCreate() { super.onCreate(); repository }
}
class AppActivity : ComponentActivity() {
    private val repo get() = (application as OxApplication).repository
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window,false)
        setContent { NativeFactoryApp(repo) }
        handleVoiceIntent(intent)
        lifecycleScope.launch {repeatOnLifecycle(Lifecycle.State.RESUMED) {repo.state.collectLatest {s->
            if(s.ready){(application as OxApplication).voiceBubble.resume(this@AppActivity);handleVoiceIntent(intent)}
        }}}
    }
    override fun onNewIntent(intent:Intent){super.onNewIntent(intent);setIntent(intent);handleVoiceIntent(intent)}
    private fun handleVoiceIntent(intent:Intent?) {
        if(intent?.action!="cn.oxfactory.OPEN_RECEPTIONIST")return
        if(!repo.state.value.ready)return
        intent.action=null
        val r=(application as OxApplication).voiceBubble.state.value.recipient ?: return
        if(repo.state.value.account==r.account&&repo.state.value.endpoint==r.origin){repo.selectDevice(r.device);repo.openWorker(r.worker)}
    }
    override fun onUserInteraction(){super.onUserInteraction();repo.interacted()}
    override fun onPostResume(){super.onPostResume();(application as OxApplication).voiceBubble.resume(this)}
    override fun onStart() { super.onStart(); repo.visible(true); (application as OxApplication).phoneControl.foreground(true); (application as OxApplication).deviceTools.onForeground() }
    override fun onStop() { (application as OxApplication).phoneControl.foreground(false); repo.visible(false); super.onStop() }
}
class DeliveryService : Service() {
    private val work=CoroutineScope(SupervisorJob()+Dispatchers.Main.immediate)
    override fun onBind(intent: Intent?): IBinder? = null
    override fun onCreate() {
        super.onCreate()
        getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel("deliveries","发送中的操作",NotificationManager.IMPORTANCE_LOW))
        val launch=PendingIntent.getActivity(this,0,Intent(this,AppActivity::class.java),PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val notification=NotificationCompat.Builder(this,"deliveries").setSmallIcon(R.drawable.ic_factory)
            .setContentTitle("牛马工厂").setContentText("正在传送")
            .setOngoing(true).setOnlyAlertOnce(true).setContentIntent(launch).build()
        startForeground(41,notification)
        work.launch { (application as OxApplication).repository.state.collectLatest { s ->
            if(s.deliveries.none { it.pending } && s.imageUploads.none {it.phase=="uploading"}) { delay(1500); stopForeground(STOP_FOREGROUND_REMOVE); stopSelf() }
        } }
    }
    override fun onStartCommand(intent: Intent?,flags: Int,startId: Int) = START_NOT_STICKY
    override fun onTimeout(startId: Int,fgsType: Int) { stopForeground(STOP_FOREGROUND_REMOVE); stopSelf() }
    override fun onDestroy() { work.cancel(); super.onDestroy() }
}
