package cn.oxfactory.mobile.qa

import android.content.pm.ApplicationInfo
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Bundle
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.FileInputStream

/** Black-box original-signed product. Talks only to a disposable synthetic hub. */
@RunWith(AndroidJUnit4::class)
class ReleaseConversationUiTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private fun nodes():List<AccessibilityNodeInfo>{val all=mutableListOf<AccessibilityNodeInfo>();fun visit(n:AccessibilityNodeInfo?){if(n==null)return;all+=n;for(i in 0 until n.childCount)visit(n.getChild(i))};val root=inst.uiAutomation.rootInActiveWindow;root?.refresh();visit(root);return all}
    private fun find(s:String)=nodes().firstOrNull {it.text?.toString()==s || it.contentDescription?.toString()==s}
    private fun waitFor(label:String,test:()->Boolean){val end=System.currentTimeMillis()+45000;while(System.currentTimeMillis()<end){if(test())return;Thread.sleep(150)};throw AssertionError(label)}
    private fun shell(s:String)=inst.uiAutomation.executeShellCommand(s).use {p->FileInputStream(p.fileDescriptor).use {String(it.readBytes()).trim()}}
    // This harness targets a separate, non-debuggable product package. Plain
    // Instrumentation key injection lacks cross-app permission; UiAutomation's
    // shell input is the same owned-emulator route used by the image tests.
    private fun back(){shell("input keyevent KEYCODE_BACK");Thread.sleep(350)}
    private fun click(label:String){
        waitFor("Missing $label"){find(label)!=null}
        var chosen:AccessibilityNodeInfo?=null
        for(node in nodes().filter {it.text?.toString()==label || it.contentDescription?.toString()==label}) {
            var n:AccessibilityNodeInfo?=node;while(n!=null&&!n.isClickable&&!n.isSelected)n=n.parent
            if(n?.isSelected==true)return
            if(n?.isClickable==true && n.isEnabled){chosen=n;break}
        }
        val rect=Rect().also {checkNotNull(chosen){"No action for $label"}.getBoundsInScreen(it)};val down=SystemClock.uptimeMillis()
        val p=MotionEvent.PointerProperties().apply {id=0;toolType=MotionEvent.TOOL_TYPE_FINGER}
        val c=MotionEvent.PointerCoords().apply {x=rect.exactCenterX();y=rect.exactCenterY();pressure=1f;size=1f}
        fun event(action:Int)=MotionEvent.obtain(down,SystemClock.uptimeMillis(),action,1,arrayOf(p),arrayOf(c),0,0,1f,1f,0,0,InputDevice.SOURCE_TOUCHSCREEN,0)
        val e=event(MotionEvent.ACTION_DOWN);try{assertTrue(inst.uiAutomation.injectInputEvent(e,true));Thread.sleep(60)}finally{e.recycle();c.pressure=0f;val up=event(MotionEvent.ACTION_UP);try{assertTrue(inst.uiAutomation.injectInputEvent(up,true))}finally{up.recycle()}}
        Thread.sleep(350)
    }
    private fun setText(n:AccessibilityNodeInfo,s:String){assertTrue(n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,Bundle().apply {putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,s)}));Thread.sleep(250)}
    private fun file(name:String)=File(inst.targetContext.filesDir,"qa-conversation-release/$name").apply {parentFile!!.mkdirs()}
    private fun screenshot(name:String){inst.uiAutomation.takeScreenshot()?.let {b->file("$name.png").outputStream().use {b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()}}
    @Test fun signedChatShowsIndependentSpeechAndScopedDeliveryAnswer() {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
        val input=File(inst.targetContext.filesDir,"qa-conversation-input.json");val c=JSONObject(input.readText());input.delete()
        check(c.optBoolean("fixture")&&c.getString("origin")=="http://192.168.50.10:28798"&&c.getString("worker")=="qa-chat-only")
        val pkg="cn.oxfactory.mobile";assertEquals(c.getString("version"),inst.targetContext.packageManager.getPackageInfo(pkg,0).versionName)
        assertEquals(0,inst.targetContext.packageManager.getApplicationInfo(pkg,0).flags and ApplicationInfo.FLAG_DEBUGGABLE)
        assertTrue(shell("am start -W -n $pkg/cn.oxfactory.mobile.preview.AppActivity").contains("Status: ok"))
        // A retained cache from an earlier disposable fixture is not user data
        // to clear. Reach the connection screen through ordinary controls.
        if(find("连接工厂")==null){
            if(find("本条对话")!=null)click("返回发送记录")
            if(nodes().none {it.isEditable} && find("返回员工")==null)back()
            if(find("返回员工")!=null)click("返回员工")
            click("设置");click("连接与设备")
        }
        waitFor("Fresh login missing"){find("连接工厂")!=null}
        setText(nodes().first {it.isEditable},c.getString("origin"));setText(nodes().last {it.isEditable},c.getString("code"));c.remove("code")
        var loggedIn=false
        try {
            click("连接工厂");waitFor("Login incomplete"){find("连接工厂")==null&&find("员工")!=null};loggedIn=true
            file("login.json").writeText("{\"ownFixtureLoggedIn\":true}")
            click("员工");click("会话验收员工")
            waitFor("Public speech missing"){find("第二条公开消息：插话之后。")!=null && find("已送达")!=null}
            assertNull(find("排队中"));assertFalse(nodes().any {it.text?.contains("Steer accepted")==true})
            screenshot("independent-live-receipt")
            click("更多发送选项");waitFor("Composer options missing"){find("添加图片")!=null && find("保持排队")!=null}
            assertNull(find("派活"));assertNull(find("项目 ID（可选）"));screenshot("compact-composer")
            click("更多发送选项");setText(nodes().first {it.isEditable},"隔离会话验收，不调用模型。")
            click("发送");click("发送记录")
            waitFor("Delivery record missing"){find("隔离会话验收，不调用模型。")!=null && find("已送达")!=null}
            assertNull(find("查看会话和执行结果"));click("隔离会话验收，不调用模型。")
            waitFor("Scoped complete answer missing"){find("本条对话")!=null && nodes().any {it.text?.startsWith("对应完整回答：")==true}}
            assertNull(find("第二条公开消息：插话之后。"));assertNull(find("中途插话问题"));screenshot("delivery-question-answer")
            click("返回发送记录");waitFor("Return to outbox failed"){find("本条对话")==null}
            back();waitFor("Sheet did not close"){find("发送记录")!=null && find("返回员工")!=null && nodes().any {it.isEditable}}
            screenshot("completed-after-question")
        } catch(e:Throwable){screenshot("failure");throw e}
        finally {
            if(loggedIn){
                if(find("本条对话")!=null)click("返回发送记录")
                if(nodes().none {it.isEditable} && find("返回员工")==null)back()
                if(find("返回员工")!=null)click("返回员工")
                click("设置");click("退出当前登录");click("退出");waitFor("Logout failed"){find("连接工厂")!=null}
                file("logout.json").writeText("{\"ownFixtureLoggedOut\":true}")
            }
        }
        file("result.json").writeText(JSONObject().put("version",c.getString("version")).put("nonDebuggable",true).put("syntheticContentOnly",true)
            .put("independentLiveMessages",true).put("noEmptyQueuedCard",true).put("receiptChineseInDetail",true).put("noAssignmentOption",true)
            .put("deliveryOpensOwnQuestionAndAnswer",true).put("ownFixtureLoggedOut",true).put("visualReviewRequired",true).toString())
    }
}
