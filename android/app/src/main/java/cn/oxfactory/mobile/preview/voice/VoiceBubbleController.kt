package cn.oxfactory.mobile.preview.voice

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.provider.Settings
import androidx.core.content.ContextCompat
import cn.oxfactory.mobile.preview.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import org.json.JSONArray
import org.json.JSONObject

data class VoiceBubbleState(val enabled:Boolean=false,val running:Boolean=false,val preparing:Boolean=false,
    val recipient:VoiceRecipient?=null,val issue:String="",val drafts:List<VoiceDraft> = emptyList())

class VoiceBubbleController(private val context:Context,private val repo:HubRepository) {
    private val prefs=context.getSharedPreferences("voice-bubble-v1",0)
    private val scope=CoroutineScope(SupervisorJob()+Dispatchers.Main.immediate)
    private val mutable=MutableStateFlow(VoiceBubbleState(enabled=prefs.getBoolean("enabled",false),
        recipient=runCatching {VoiceRecipient.from(JSONObject(prefs.getString("recipient","")!!))}.getOrNull(),
        drafts=runCatching {JSONArray(prefs.getString("drafts","[]")).objects().map(VoiceDraft::from)}.getOrDefault(emptyList())))
    val state=mutable.asStateFlow()
    val left get()=prefs.getBoolean("left",false)
    val height get()=prefs.getFloat("height",.45f).coerceIn(0f,1f)
    fun position(left:Boolean,height:Float){prefs.edit().putBoolean("left",left).putFloat("height",height.coerceIn(0f,1f)).apply()}
    fun permissionsReady()=Settings.canDrawOverlays(context)&&ContextCompat.checkSelfPermission(context,Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED
    fun choose(r:VoiceRecipient){disable();prefs.edit().putString("recipient",r.toJson().toString()).apply();mutable.update {it.copy(recipient=r,issue="")}}
    /** Only called by a RESUMED Activity or explicit settings gesture. No boot
     * receiver, sticky restart, or background permission workaround. */
    fun enable(activity:Activity) {
        if(activity.isFinishing||!permissionsReady()){issue("请先允许悬浮显示和麦克风");return}
        val r=state.value.recipient ?: run {issue("先选择接线员");return}
        if(!repo.state.value.authenticated||repo.state.value.account!=r.account||repo.state.value.endpoint!=r.origin){issue("请先连接接线员所在的中转");return}
        prefs.edit().putBoolean("enabled",true).apply();mutable.update {it.copy(enabled=true,issue="")}
        runCatching {ContextCompat.startForegroundService(activity,Intent(activity,VoiceBubbleService::class.java))}.onFailure {issue("请回到此页重新开启接线球")}
    }
    fun resume(activity:Activity){if(state.value.enabled&&!state.value.running&&permissionsReady()&&repo.state.value.authenticated&&repo.state.value.account==state.value.recipient?.account)enable(activity)}
    fun disable(){prefs.edit().putBoolean("enabled",false).apply();mutable.update {it.copy(enabled=false,issue="")};context.stopService(Intent(context,VoiceBubbleService::class.java))}
    internal fun running(value:Boolean){mutable.update {it.copy(running=value,preparing=if(value)it.preparing else false)}}
    internal fun preparing(value:Boolean){mutable.update {it.copy(preparing=value)}}
    internal fun issue(value:String){mutable.update {it.copy(issue=value)}}
    private fun persistDrafts(next:List<VoiceDraft>){check(prefs.edit().putString("drafts",JSONArray(next.map {it.toJson()}).toString()).commit());mutable.update {it.copy(drafts=next)}}
    fun remove(id:String){persistDrafts(state.value.drafts.filterNot {it.id==id})}
    fun submit(d:VoiceDraft,complete:(String?,String?)->Unit={_,_->}) {
        if(state.value.drafts.none {it.id==d.id})persistDrafts(state.value.drafts+d)
        scope.launch {
            try {val id=withContext(Dispatchers.IO){repo.sendVoice(d.recipient,d.id,d.text)};remove(d.id);complete(id,null)}
            catch(_:CancellationException) {throw CancellationException()}
            catch(e:Exception){val message=e.message?.takeIf {it.length<80} ?: "发送未成功，文字已保留";issue(message);complete(null,message)}
        }
    }
}
