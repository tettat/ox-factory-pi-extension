package cn.oxfactory.mobile.qa

import android.app.Activity
import android.media.*
import android.os.*
import android.view.WindowManager
import android.widget.*
import java.io.File

/** Plays a known synthetic sentence through the phone speaker, NOT an injected
 * recognition callback. The product must acquire it from the actual microphone. */
class VoicePlaybackActivity:Activity() {
    private val handler=Handler(Looper.getMainLooper())
    private var player:MediaPlayer?=null;private var previousVolume=0
    override fun onCreate(state:Bundle?) {
        super.onCreate(state);window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val audio=getSystemService(AudioManager::class.java);previousVolume=audio.getStreamVolume(AudioManager.STREAM_MUSIC)
        audio.setStreamVolume(AudioManager.STREAM_MUSIC,(audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)*.6f).toInt(),0)
        val label=TextView(this).apply {text="接线球 USB 真机验收\n\n合成语音播放，麦克风实录\n\n松手发送 / 移远取消";textSize=20f;setPadding(40,120,40,40);setBackgroundColor(0xfffffbed.toInt())};setContentView(label)
        if(intent.getBooleanExtra("play",false))handler.postDelayed({
            val file=File(filesDir,"voice-qa.wav")
            if(file.isFile)player=MediaPlayer().apply {setDataSource(file.path);setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());prepare();start();label.append("\n\n正在播放测试句子")}
        },intent.getLongExtra("delay",2500L).coerceIn(500,20000))
    }
    override fun onDestroy(){handler.removeCallbacksAndMessages(null);player?.release();getSystemService(AudioManager::class.java).setStreamVolume(AudioManager.STREAM_MUSIC,previousVolume,0);super.onDestroy()}
}
