package cn.oxfactory.mobile.preview.voice

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import org.vosk.Model
import org.vosk.Recognizer
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.zip.ZipInputStream
import kotlin.math.sqrt

/** Single serial native owner: close cannot race a recognizer. PCM stays in RAM
 * and is discarded after each read; no network client or persisted recording. */
class OfflineSpeech(private val context:Context):AutoCloseable {
    interface Listener {
        fun ready()
        fun partial(text:String,level:Float)
        fun final(text:String)
        fun error(message:String)
    }
    private val executor=Executors.newSingleThreadExecutor()
    private val main=Handler(Looper.getMainLooper())
    private val closed=AtomicBoolean(false)
    private val generation=AtomicLong()
    private val stopping=AtomicBoolean(false)
    private var model:Model?=null
    @Volatile private var recorder:AudioRecord?=null
    fun prepare(result:(String?)->Unit) {
        executor.execute {val error=runCatching {load()}.exceptionOrNull();main.post {if(!closed.get())result(if(error==null)null else "离线语音未准备好，请重新开启")}}
    }
    private fun load():Model {
        model?.let{return it}
        check(!closed.get())
        val root=File(context.noBackupFilesDir,"voice-model-v1");val name="vosk-model-small-cn-0.22"
        val installed=File(root,name)
        if(!File(installed,".complete").isFile) {
            val staging=File(root,"staging");staging.deleteRecursively();check(staging.mkdirs())
            var total=0L;var count=0
            try {
                ZipInputStream(context.assets.open("asr/$name.zip")).use {zip->
                    while(true) {
                        check(!closed.get());val entry=zip.nextEntry ?: break;check(++count<500)
                        val target=File(staging,entry.name).canonicalFile
                        check(target.path.startsWith(staging.canonicalPath+File.separator))
                        if(entry.isDirectory)target.mkdirs() else {
                            target.parentFile!!.mkdirs();target.outputStream().use {out->
                                val buffer=ByteArray(32768)
                                while(true){val n=zip.read(buffer);if(n<0)break;total+=n;check(total<150_000_000);out.write(buffer,0,n)}
                            }
                        };zip.closeEntry()
                    }
                }
                val unpacked=File(staging,name);check(File(unpacked,"am/final.mdl").isFile&&File(unpacked,"conf/model.conf").isFile)
                installed.deleteRecursively();check(unpacked.renameTo(installed));File(installed,".complete").writeText("0.22")
            } finally {staging.deleteRecursively()}
        }
        check(!closed.get());return Model(installed.path).also {model=it}
    }
    @SuppressLint("MissingPermission") // Granted by visible settings before the microphone FGS starts.
    fun start(listener:Listener) {
        val token=generation.incrementAndGet();stopping.set(false)
        fun dispatch(action:()->Unit){main.post {if(!closed.get()&&generation.get()==token)action()}}
        executor.execute {
            var audio:AudioRecord?=null
            try {
                val loaded=load();if(stopping.get()||generation.get()!=token){dispatch {listener.final("")};return@execute}
                val bufferSize=maxOf(6400,AudioRecord.getMinBufferSize(16000,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT))
                audio=AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION,16000,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT,bufferSize)
                check(audio.state==AudioRecord.STATE_INITIALIZED)
                recorder=audio
                if(stopping.get()||generation.get()!=token){dispatch {listener.final("")};return@execute}
                Recognizer(loaded,16000f).use {recognizer->
                    audio.startRecording();check(audio.recordingState==AudioRecord.RECORDSTATE_RECORDING)
                    dispatch {listener.ready()}
                    val data=ShortArray(1600);val segments=mutableListOf<String>()
                    while(!stopping.get()&&!closed.get()&&generation.get()==token) {
                        val n=audio.read(data,0,data.size);if(stopping.get()||generation.get()!=token)break;check(n>0)
                        val done=recognizer.acceptWaveForm(data,n)
                        val partial=if(done){JSONObject(recognizer.result).optString("text").takeIf {it.isNotBlank()}?.let {segments+=it};""}else JSONObject(recognizer.partialResult).optString("partial")
                        val text=cleanVoiceText((segments+partial).filter {it.isNotBlank()}.joinToString(" "))
                        val level=(sqrt((0 until n).sumOf {data[it].toDouble()*data[it]}/n)/3000).toFloat().coerceIn(0f,1f)
                        dispatch {listener.partial(text,level)}
                    }
                    // Stop microphone BEFORE final decoding or any network work.
                    runCatching {audio.stop()}
                    if(!closed.get()&&generation.get()==token) {
                        val tail=JSONObject(recognizer.finalResult).optString("text")
                        val text=cleanVoiceText((segments+tail).filter {it.isNotBlank()}.joinToString(" "))
                        dispatch {listener.final(text)}
                    }
                }
            } catch(_:Exception) {dispatch {listener.error("没能录到声音，请检查麦克风权限后重试")}}
            catch(_:LinkageError) {dispatch {listener.error("此设备暂不支持离线语音")}}
            finally {runCatching {audio?.stop()};audio?.release();if(recorder===audio)recorder=null}
        }
    }
    fun finish(){stopping.set(true);runCatching {recorder?.stop()}}
    fun cancel(){generation.incrementAndGet();finish()}
    override fun close() {if(closed.compareAndSet(false,true)){cancel();executor.execute {model?.close();model=null};executor.shutdown()}}
}
