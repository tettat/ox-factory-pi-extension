package cn.oxfactory.mobile.preview

import android.app.*
import android.content.Intent
import android.os.IBinder
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.*

/** Explicitly user-enabled connection to selected, paired computers. No boot
 * receiver, background permission prompts, UI automation, or sticky resurrection. */
class DeviceToolsService:Service() {
    private val scope=CoroutineScope(SupervisorJob()+Dispatchers.Main.immediate)
    private var job:Job?=null
    private val tools get()=(application as OxApplication).deviceTools
    override fun onBind(intent:Intent?):IBinder?=null
    override fun onCreate() {
        super.onCreate()
        getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel("device-tools","手机工具连接",NotificationManager.IMPORTANCE_LOW))
        val launch=PendingIntent.getActivity(this,50,Intent(this,AppActivity::class.java),PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val stop=PendingIntent.getService(this,51,Intent(this,DeviceToolsService::class.java).setAction("stop"),PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        startForeground(50,NotificationCompat.Builder(this,"device-tools").setSmallIcon(R.drawable.ic_factory).setContentTitle("手机工具已开启")
            .setContentText("连接已授权的电脑").setContentIntent(launch).addAction(0,"关闭连接",stop).setOngoing(true).setOnlyAlertOnce(true).build())
    }
    override fun onStartCommand(intent:Intent?,flags:Int,startId:Int):Int {
        if(intent?.action=="stop") {tools.disableAll();stopSelf();return START_NOT_STICKY}
        if(job?.isActive!=true)job=scope.launch {try{tools.serve()}finally{stopForeground(STOP_FOREGROUND_REMOVE);stopSelf()}}
        return START_NOT_STICKY
    }
    override fun onDestroy(){scope.cancel();tools.stopped();super.onDestroy()}
}
