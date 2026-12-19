package cn.oxfactory.mobile.preview
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import kotlinx.coroutines.*
import org.json.JSONObject
import android.util.Base64
import android.view.WindowInsets
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.unit.dp

/** Synthetic-only debug entry. Not merged into release manifest or bytecode. */
class PhoneControlPreviewActivity:ComponentActivity() {
    private val scope=CoroutineScope(SupervisorJob()+Dispatchers.Main.immediate)
    private lateinit var primary:EditText
    private var showCapture by mutableStateOf(false)
    private fun imeVisible()=android.os.Build.VERSION.SDK_INT>=30&&window.decorView.rootWindowInsets?.isVisible(WindowInsets.Type.ime())==true
    override fun onCreate(savedInstanceState:Bundle?){
        super.onCreate(savedInstanceState)
        setContent {FactoryTheme("paper") {Surface(color=fc.canvas) {Column(Modifier.statusBarsPadding()) {
            val repoState by (application as OxApplication).repository.state.collectAsState()
            val toolState by (application as OxApplication).deviceTools.state.collectAsState()
            Text("QA auth=${repoState.authenticated} sid=${repoState.sessionId.length} tools=${toolState.available} pcs=${toolState.computers.size} ${toolState.error}")
            Button({probe()}){Text("运行工作屏验证")}
            Button({isolation()}){Text("运行隔离与接管验证")}
            Row {Button({pairFixture()}){Text("连接隔离 Hub")};Button({showCapture=!showCapture}){Text("显示聊天截图")}}
            if(showCapture){val p=remember{runCatching{JSONObject(openFileInput("capture-view.json").bufferedReader().readText())}.getOrNull()};val s by (application as OxApplication).repository.state.collectAsState();if(p!=null)PhoneControlChatImage(p.getString("operationId"),p.getString("computer"),s.sessionId,s.endpoint)}
            AndroidView(factory={EditText(it).also {e->primary=e;e.setText("PRIMARY");e.isSingleLine=true}},modifier=Modifier.fillMaxWidth().height(52.dp))
            Box(Modifier.weight(1f)){PhoneControlPage {finish()}}
        }}}}
    }
    private fun probe(){scope.launch {
        val c=(application as OxApplication).phoneControl;val proof=JSONObject().put("passed",false)
        fun save(){openFileOutput("workspace-proof.json",MODE_PRIVATE).use{it.write(proof.toString(2).toByteArray())}}
        suspend fun call(action:String,body:JSONObject=JSONObject()):JSONObject {val r=c.local(action,body);proof.put(action,r);save();check(r.optBoolean("ok")){r.optString("error")};return r.getJSONObject("data")}
        var screen=""
        try{
            proof.put("status",call("control.status"));call("control.apps")
            screen=call("control.open",JSONObject().put("package","cn.oxfactory.mobile.qa")).getString("screen");delay(900)
            val capture=call("control.capture",JSONObject().put("screen",screen));openFileOutput("workspace-before.jpg",MODE_PRIVATE).use{it.write(Base64.decode(capture.getString("base64"),Base64.NO_WRAP))};proof.getJSONObject("control.capture").getJSONObject("data").remove("base64")
            call("control.tap",JSONObject().put("screen",screen).put("frame",capture.getString("frame")).put("x",360).put("y",145));delay(600)
            val after=call("control.capture",JSONObject().put("screen",screen));openFileOutput("workspace-after.jpg",MODE_PRIVATE).use{it.write(Base64.decode(after.getString("base64"),Base64.NO_WRAP))};proof.getJSONObject("control.capture").getJSONObject("data").remove("base64")
            call("control.swipe",JSONObject().put("screen",screen).put("frame",after.getString("frame")).put("x",360).put("y",1000).put("x2",360).put("y2",500).put("durationMs",400));delay(600)
            val moved=call("control.capture",JSONObject().put("screen",screen));openFileOutput("workspace-scrolled.jpg",MODE_PRIVATE).use{it.write(Base64.decode(moved.getString("base64"),Base64.NO_WRAP))};proof.getJSONObject("control.capture").getJSONObject("data").remove("base64")
            proof.put("dispatchCompleted",true) // actual effect is checked independently in the fixture
        }catch(e:Exception){proof.put("error",e.message?:e.javaClass.simpleName)}finally{
            if(screen.isNotBlank())runCatching {proof.put("closed",c.local("control.close",JSONObject().put("screen",screen)))}
            save()
        }
    }}
    private fun pairFixture(){
        val input=JSONObject(openFileInput("control-pairing.json").bufferedReader().readText())
        check(input.getString("endpoint")=="http://192.168.50.10:18892")
        (application as OxApplication).repository.login(input.getString("endpoint"),input.getString("code")){ok->
            openFileOutput("pairing-proof.json",MODE_PRIVATE).use{it.write(JSONObject().put("paired",ok).toString().toByteArray())}
        }
    }
    private fun isolation(){scope.launch {
        val c=(application as OxApplication).phoneControl;val proof=JSONObject().put("passed",false);var screen=""
        fun save(){openFileOutput("isolation-proof.json",MODE_PRIVATE).use{it.write(proof.toString(2).toByteArray())}}
        suspend fun call(action:String,body:JSONObject=JSONObject(),owner:String="qa-pc",id:String="probe_"+java.util.UUID.randomUUID().toString().replace("-",""),time:Long=System.currentTimeMillis()):JSONObject {
            val r=c.client.call(owner,action,body,id,time);val summary=JSONObject(r.toString());summary.optJSONObject("data")?.remove("base64");proof.put(action,summary);save();return r
        }
        fun ok(r:JSONObject):JSONObject {check(r.optBoolean("ok")){r.optString("error")};return r.getJSONObject("data")}
        suspend fun capture():JSONObject=ok(call("control.capture",JSONObject().put("screen",screen)))
        fun framed(frame:JSONObject)=JSONObject().put("screen",screen).put("frame",frame.getString("frame"))
        try {
            primary.requestFocus();(getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager).showSoftInput(primary,InputMethodManager.SHOW_IMPLICIT)
            for(i in 0..20){if(imeVisible())break;delay(400)}
            proof.put("primaryBefore",primary.text.toString()).put("imeBefore",imeVisible())
            screen=ok(call("control.open",JSONObject().put("package","cn.oxfactory.mobile.qa"))).getString("screen");delay(600)
            proof.put("crossOwnerDenied",call("control.capture",JSONObject().put("screen",screen),"other-pc").optString("error")=="SCREEN_NOT_OWNED")
            val frame=capture();val tap=framed(frame).put("x",360).put("y",145);val id="probe_"+java.util.UUID.randomUUID().toString().replace("-","");val time=System.currentTimeMillis()
            val first=call("control.tap",tap,id=id,time=time);ok(first);proof.put("duplicateReceipt",call("control.tap",tap,id=id,time=time).toString()==first.toString())
            proof.put("staleFrameDenied",call("control.tap",tap).optString("error")=="FRAME_EXPIRED")
            ok(call("control.tap",framed(capture()).put("x",360).put("y",280)))
            ok(call("control.text",framed(capture()).put("text","SECONDARY")))
            ok(call("control.key",framed(capture()).put("key","delete")))
            ok(call("control.swipe",framed(capture()).put("x",360).put("y",1000).put("x2",360).put("y2",600).put("durationMs",400)));delay(500)
            val end=capture();openFileOutput("workspace-isolation.jpg",MODE_PRIVATE).use{it.write(Base64.decode(end.getString("base64"),Base64.NO_WRAP))}
            proof.put("primaryAfter",primary.text.toString()).put("imeAfter",imeVisible())
            ok(call("control.tap",framed(end).put("x",360).put("y",1000),"local"))
            proof.put("agentBlockedAfterTakeover",call("control.capture",JSONObject().put("screen",screen)).optString("error")=="SCREEN_NOT_OWNED")
            proof.put("remoteCloseBlocked",call("control.close",JSONObject().put("screen",screen)).optString("error")=="SCREEN_NOT_OWNED")
            proof.put("dispatchCompleted",true)
        }catch(e:Exception){proof.put("error",e.message?:e.javaClass.simpleName)}finally {
            if(screen.isNotBlank())runCatching {proof.put("closed",c.local("control.close",JSONObject().put("screen",screen)))}
            save()
        }
    }}
    override fun onStart(){super.onStart();(application as OxApplication).phoneControl.foreground(true)}
    override fun onStop(){(application as OxApplication).phoneControl.foreground(false);super.onStop()}
    override fun onDestroy(){scope.cancel();super.onDestroy()}
}
