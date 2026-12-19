package cn.oxfactory.mobile.preview.voice

import android.app.*
import android.content.*
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.os.*
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import cn.oxfactory.mobile.preview.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import java.util.UUID

/** User-enabled voice messaging FGS, launched while settings is visible. Idle
 * means NO AudioRecord. Not sticky: an OS kill requires a visible app resume. */
class VoiceBubbleService:Service() {
    private val app get()=application as OxApplication
    private val control get()=app.voiceBubble
    private val main=Handler(Looper.getMainLooper())
    private val scope=CoroutineScope(SupervisorJob()+Dispatchers.Main.immediate)
    private var overlay:VoiceBubbleOverlay?=null;private var speech:OfflineSpeech?=null
    private var turn:Turn?=null;private var receiverRegistered=false;private var ready=false;private var lastReceipt=""
    private data class Turn(val id:String,val recipient:VoiceRecipient,val gate:VoiceCommitGate=VoiceCommitGate(),var text:String="",var released:Boolean=false,var cancel:Boolean=false,var final:Boolean=false)
    private val screen=object:BroadcastReceiver(){override fun onReceive(context:Context?,intent:Intent?) {
        if(intent?.action==Intent.ACTION_SCREEN_OFF){cancel();overlay?.close();overlay=null}
        if(intent?.action==Intent.ACTION_USER_PRESENT)showOverlay()
    }}
    override fun onBind(intent:Intent?) :IBinder?=null
    override fun onCreate() {
        super.onCreate()
        val nm=getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel("voice-bubble","语音接线球",NotificationManager.IMPORTANCE_LOW))
        val open=PendingIntent.getActivity(this,70,Intent(this,AppActivity::class.java).setAction("cn.oxfactory.OPEN_RECEPTIONIST").addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val stop=PendingIntent.getService(this,71,Intent(this,VoiceBubbleService::class.java).setAction("disable"),PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val n=NotificationCompat.Builder(this,"voice-bubble").setSmallIcon(R.drawable.ic_factory).setContentTitle("语音接线球")
            .setContentText("长按说话 · 待机时不录音").setOngoing(true).setOnlyAlertOnce(true).setContentIntent(open).addAction(0,"关闭",stop).build()
        try {
            ServiceCompat.startForeground(this,74,n,if(Build.VERSION.SDK_INT>=30)ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0)
            if(!control.state.value.enabled||!control.permissionsReady()||control.state.value.recipient==null){stopSelf();return}
            control.running(true);control.preparing(true)
            speech=OfflineSpeech(this).also {engine->engine.prepare {error->control.preparing(false);ready=error==null;if(error!=null)control.issue(error)}}
            showOverlay()
            ContextCompat.registerReceiver(this,screen,IntentFilter().apply {addAction(Intent.ACTION_SCREEN_OFF);addAction(Intent.ACTION_USER_PRESENT)},ContextCompat.RECEIVER_NOT_EXPORTED);receiverRegistered=true
            scope.launch {app.repository.state.collectLatest {s->
                val r=control.state.value.recipient
                if(r!=null&&(s.ready&&s.account!=r.account||s.loginRequired)) {cancel();control.issue("请重新连接接线员所在的中转");stopSelf()}
            }}
        } catch(_:Exception){control.issue("接线球未启动，请检查悬浮显示和麦克风权限");stopSelf()}
    }
    private fun showOverlay() {
        if(overlay!=null||!control.state.value.enabled||!control.permissionsReady())return
        if(getSystemService(KeyguardManager::class.java).isKeyguardLocked)return
        runCatching {VoiceBubbleOverlay(this,control.left,control.height,{app.repository.state.value.reduceMotion},::effect,control::position)}
            .onSuccess {overlay=it}.onFailure {control.issue("无法显示接线球，请重新允许悬浮窗");stopSelf()}
    }
    override fun onStartCommand(intent:Intent?,flags:Int,startId:Int):Int {if(intent?.action=="disable")control.disable();return START_NOT_STICKY}
    private fun openApp() {runCatching {startActivity(Intent(this,AppActivity::class.java).setAction("cn.oxfactory.OPEN_RECEPTIONIST").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP))}.onFailure {control.issue("请从通知打开工厂")}}
    private fun effect(e:BubbleGesture.Effect) {when(e) {
        BubbleGesture.Effect.Open->openApp()
        BubbleGesture.Effect.StartVoice->begin()
        is BubbleGesture.Effect.CancelHint->{turn?.let {it.cancel=e.cancelled;overlay?.hint(it.recipient.name,it.text,if(e.cancelled)"松开取消" else "松开发送",e.cancelled)}}
        is BubbleGesture.Effect.Release->release(e.cancelled)
        else->Unit
    }}
    private fun begin() {
        lastReceipt=""
        main.removeCallbacks(hide)
        val r=control.state.value.recipient ?: return
        if(!ready){brief(r.name,"离线语音准备中，请稍后再试");return}
        if(control.state.value.drafts.size>=20){brief(r.name,"先在接线球设置中处理待发送文字");return}
        if(!control.permissionsReady()){control.issue("请重新允许麦克风和悬浮显示");stopSelf();return}
        val t=Turn("voice-${UUID.randomUUID()}",r);turn=t
        overlay?.hint(r.name,"","正在打开麦克风")
        speech?.start(object:OfflineSpeech.Listener {
            override fun ready(){if(turn!==t)return;overlay?.haptic();overlay?.hint(r.name,"","松开发送");main.postDelayed(limit,60_000)}
            override fun partial(text:String,level:Float){if(turn!==t||t.released)return;t.text=text;overlay?.hint(r.name,text,if(t.cancel)"松开取消" else "松开发送",t.cancel,level)}
            override fun final(text:String) {
                if(turn!==t)return;t.final=true;t.text=text;main.removeCallbacks(limit);main.removeCallbacks(finalTimeout)
                val send=t.gate.result(text);if(send!=null)commit(t,send)
                else if(t.released){turn=null;brief(r.name,"没有听清，请再说一次")}
                else overlay?.hint(r.name,text,"已达 60 秒 · 松开发送",t.cancel)
            }
            override fun error(message:String){if(turn!==t)return;cancel();brief(r.name,message)}
        })
    }
    private val limit=Runnable {turn?.let {speech?.finish();overlay?.hint(it.recipient.name,it.text,"已达 60 秒 · 松开发送",it.cancel)}}
    private val finalTimeout=Runnable {turn?.let {val name=it.recipient.name;cancel();brief(name,"识别超时，请再试一次")}}
    private val hide=Runnable {overlay?.hideHint()}
    private fun release(cancelled:Boolean) {
        val t=turn ?: run {overlay?.dock();return}
        main.removeCallbacks(limit);t.released=true
        if(cancelled){t.gate.release(true);cancel();brief(t.recipient.name,"已取消");return}
        val text=t.gate.release(false)
        if(text!=null){commit(t,text);return}
        if(t.final){turn=null;brief(t.recipient.name,"没有听清，请再说一次");return}
        speech?.finish();overlay?.busy(true);overlay?.hint(t.recipient.name,t.text,"识别中")
        main.postDelayed(finalTimeout,10_000)
    }
    private fun commit(t:Turn,text:String) {
        if(turn!==t)return;turn=null;main.removeCallbacks(limit);main.removeCallbacks(finalTimeout)
        if(!control.state.value.enabled||control.state.value.recipient!=t.recipient){t.gate.cancel();return}
        // No automatic send on engine endpoint/timeout. The gate above requires
        // both a final transcript AND an uncancelled finger-up.
        lastReceipt=t.id
        control.submit(VoiceDraft(t.id,t.recipient,text)) {id,error->
            if(error!=null) {brief(t.recipient.name,"文字已保留 · 在接线球设置中重试");return@submit}
            if(id!=null)scope.launch {
                val s=withTimeoutOrNull(12_000){app.repository.state.first {it.deliveries.any {d->d.id==id&&!d.pending}}}
                val d=s?.deliveries?.find {it.id==id}
                if(d!=null&&d.phase!="delivered")control.issue(d.error.ifBlank {"发送未确认，可在发送记录中重试"})
                if(d!=null&&lastReceipt==id&&turn==null)brief(t.recipient.name,when(d.phase){"delivered"->"已送达";"uncertain"->"回执待确认 · 查看发送记录";else->"未送达 · 在发送记录中重试"})
            }
        }
        brief(t.recipient.name,"发送中")
    }
    private fun brief(name:String,text:String){overlay?.dock();overlay?.hint(name,text,"接线球");main.removeCallbacks(hide);main.postDelayed(hide,1800)}
    private fun cancel(){turn?.gate?.cancel();turn=null;speech?.cancel();main.removeCallbacks(limit);main.removeCallbacks(finalTimeout);overlay?.dock()}
    override fun onConfigurationChanged(newConfig:Configuration){super.onConfigurationChanged(newConfig);cancel();overlay?.configurationChanged()}
    override fun onDestroy(){cancel();main.removeCallbacksAndMessages(null);speech?.close();speech=null;overlay?.close();overlay=null;if(receiverRegistered)unregisterReceiver(screen);scope.cancel();control.running(false);stopForeground(STOP_FOREGROUND_REMOVE);super.onDestroy()}
}
