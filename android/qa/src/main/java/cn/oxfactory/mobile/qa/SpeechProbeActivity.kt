package cn.oxfactory.mobile.qa

import android.app.Activity
import android.content.Intent
import android.os.*
import android.speech.*
import android.widget.TextView
import org.json.JSONObject
import java.io.File

/** Local QA only. No microphone is opened if the OS has no on-device engine. */
class SpeechProbeActivity:Activity(),RecognitionListener {
    private var recognizer:SpeechRecognizer?=null
    private val result=JSONObject()
    private lateinit var label:TextView
    override fun onCreate(state:Bundle?) {
        super.onCreate(state);label=TextView(this).apply {textSize=20f;setPadding(32,80,32,32)};setContentView(label)
        val onDevice=Build.VERSION.SDK_INT>=31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(this)
        result.put("model",Build.MODEL).put("sdk",Build.VERSION.SDK_INT).put("systemRecognition",SpeechRecognizer.isRecognitionAvailable(this)).put("onDeviceRecognition",onDevice)
        if(onDevice)requestPermissions(arrayOf(android.Manifest.permission.RECORD_AUDIO),1) else save("系统没有提供可调用的离线语音识别；未打开麦克风")
    }
    override fun onRequestPermissionsResult(code:Int,permissions:Array<out String>,grants:IntArray) {
        super.onRequestPermissionsResult(code,permissions,grants)
        if(grants.firstOrNull()!=0){save("麦克风未授权");return}
        if(Build.VERSION.SDK_INT>=31) {recognizer=SpeechRecognizer.createOnDeviceSpeechRecognizer(this).also {it.setRecognitionListener(this);it.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(RecognizerIntent.EXTRA_LANGUAGE,"zh-CN").putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL,RecognizerIntent.LANGUAGE_MODEL_FREE_FORM))}}
        Handler(mainLooper).postDelayed({recognizer?.cancel();save("检测已结束")},12000)
    }
    private fun save(status:String){result.put("status",status);File(filesDir,"speech-probe.json").writeText(result.toString(2));label.text=result.toString(2)}
    override fun onReadyForSpeech(params:Bundle?){result.put("ready",true);save("麦克风已就绪")}
    override fun onError(error:Int){result.put("error",error);save("系统识别返回错误")}
    override fun onResults(results:Bundle?){result.put("results",results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.joinToString());save("已返回转写")}
    override fun onBeginningOfSpeech(){}
    override fun onRmsChanged(rmsdB:Float){}
    override fun onBufferReceived(buffer:ByteArray?){}
    override fun onEndOfSpeech(){}
    override fun onPartialResults(partialResults:Bundle?){}
    override fun onEvent(eventType:Int,params:Bundle?){}
    override fun onDestroy(){recognizer?.destroy();super.onDestroy()}
}
