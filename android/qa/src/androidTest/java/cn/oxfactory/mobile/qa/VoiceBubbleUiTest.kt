package cn.oxfactory.mobile.qa

import android.accessibilityservice.AccessibilityServiceInfo
import android.graphics.*
import android.os.*
import android.view.*
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** External ordinary-UI driver. Product is the original-signed, non-debuggable
 * APK. No product files/recognition callbacks/network sends are injected. */
@RunWith(AndroidJUnit4::class)
class VoiceBubbleUiTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private val args get()=InstrumentationRegistry.getArguments()
    private fun preflight(){check(args.getString("physicalOptIn")=="22011211C-voice-code27");check(Build.MODEL=="22011211C"&&Build.VERSION.SDK_INT==31);val info=inst.uiAutomation.serviceInfo;info.flags=info.flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS;inst.uiAutomation.serviceInfo=info}
    private fun nodes():List<AccessibilityNodeInfo> {
        val result=mutableListOf<AccessibilityNodeInfo>()
        fun visit(n:AccessibilityNodeInfo?){if(n==null)return;if(n.packageName?.toString() !in listOf("cn.oxfactory.mobile","cn.oxfactory.mobile.qa"))return;result+=n;for(i in 0 until n.childCount)visit(n.getChild(i))}
        inst.uiAutomation.windows.forEach {visit(it.root)};return result
    }
    private fun text()=nodes().mapNotNull {it.text?.toString()}.joinToString("\n")
    private fun capture(name:String){inst.uiAutomation.takeScreenshot()?.let {b->File(inst.targetContext.filesDir,"voice-$name.png").outputStream().use{b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()}}
    @Test fun setRecipientSearch(){preflight();val field=nodes().first {it.packageName.toString()=="cn.oxfactory.mobile"&&it.isEditable&&!it.isPassword};assertTrue(field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,Bundle().apply{putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,"元太")}))}
    @Test fun physicalGesture() {
        preflight();val scenario=args.getString("scenario")?:"cancel"
        check(scenario in listOf("send","cancel","drag_pause_cancel","drag_release","tap"))
        val bubble=nodes().first {it.contentDescription?.toString()?.startsWith("语音接线球，")==true}
        val r=Rect().also {bubble.getBoundsInScreen(it)};var x=r.centerX().toFloat();var y=r.centerY().toFloat();val start=SystemClock.uptimeMillis()
        fun event(action:Int){val e=MotionEvent.obtain(start,SystemClock.uptimeMillis(),action,x,y,0);e.source=InputDevice.SOURCE_TOUCHSCREEN;try{assertTrue("Device input permission denied",inst.uiAutomation.injectInputEvent(e,true))}finally{e.recycle()}}
        val proof=JSONObject().put("scenario",scenario).put("physicalModel",Build.MODEL).put("sdk",Build.VERSION.SDK_INT).put("productPrivateDataRead",false)
        var released=false
        try {
            event(MotionEvent.ACTION_DOWN)
            if(scenario=="tap"){Thread.sleep(90);event(MotionEvent.ACTION_UP);released=true;Thread.sleep(1200);assertTrue(nodes().any {it.contentDescription?.toString()=="返回员工"});proof.put("openedConversation",true)}
            else if(scenario=="drag_release") {
                for(i in 1..7){Thread.sleep(100);x-=25;event(MotionEvent.ACTION_MOVE)}
                assertFalse(text().contains("松开发送"));event(MotionEvent.ACTION_UP);released=true;Thread.sleep(1200);assertFalse(text().contains("松开发送"));proof.put("noRecordingAfterDragUp",true)
            } else {
                if(scenario=="drag_pause_cancel") {
                    val direction=if(x>540)-1 else 1
                    for(i in 1..7){Thread.sleep(140);x+=direction*25;event(MotionEvent.ACTION_MOVE)}
                    assertFalse("Must not record during movement",text().contains("松开发送"));proof.put("movementDidNotRecord",true)
                }
                Thread.sleep(1100);assertTrue("Recording prompt must be visible",text().contains("松开发送"));capture("$scenario-recording");proof.put("recordingPrompt",true)
                Thread.sleep(5000);proof.put("visibleTranscript",text().take(1800));capture("$scenario-transcript")
                if(scenario!="send") {
                    val original=x;val direction=if(x>540)-1 else 1;x+=direction*360;event(MotionEvent.ACTION_MOVE);Thread.sleep(200)
                    assertTrue(text().contains("松开取消"));capture("$scenario-cancel");proof.put("cancelHint",true)
                    x=original;event(MotionEvent.ACTION_MOVE);Thread.sleep(180);assertTrue(text().contains("松开发送"));proof.put("returnToResume",true)
                    x=original+direction*360;event(MotionEvent.ACTION_MOVE);Thread.sleep(180)
                }
                event(MotionEvent.ACTION_UP);released=true;Thread.sleep(500);capture("$scenario-released");proof.put("afterRelease",text().take(1500))
            }
            proof.put("passed",true)
        }finally{if(!released)event(MotionEvent.ACTION_CANCEL);File(inst.targetContext.filesDir,"voice-$scenario.json").writeText(proof.toString(2))}
    }
}
