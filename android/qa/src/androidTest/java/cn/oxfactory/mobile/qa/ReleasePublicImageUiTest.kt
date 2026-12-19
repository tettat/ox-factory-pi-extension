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

/** Black-box frozen signed APK, real system picker and ordinary URI viewer.
 * Only an owned emulator and a temporary single-device operator pairing. */
@RunWith(AndroidJUnit4::class)
class ReleasePublicImageUiTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private val target="cn.oxfactory.mobile"
    private fun file(name:String)=File(inst.targetContext.filesDir,"qa-public-image/$name").apply {parentFile!!.mkdirs()}
    private fun nodes():List<AccessibilityNodeInfo> {
        val rows=mutableListOf<AccessibilityNodeInfo>()
        fun walk(n:AccessibilityNodeInfo?){if(n==null)return;rows.add(n);for(i in 0 until n.childCount)walk(n.getChild(i))}
        val root=inst.uiAutomation.rootInActiveWindow;root?.refresh();walk(root);return rows
    }
    private fun find(text:String)=nodes().firstOrNull {it.text?.toString()==text||it.contentDescription?.toString()==text}
    private fun screenshot(name:String){inst.uiAutomation.takeScreenshot()?.let {b->file("$name.png").outputStream().use {b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()}}
    private fun waitFor(label:String,timeout:Long=45000,check:()->Boolean) {
        val end=System.currentTimeMillis()+timeout
        while(System.currentTimeMillis()<end){if(check())return;Thread.sleep(if(timeout>60000)1000 else 150)}
        screenshot("failure");throw AssertionError(label)
    }
    private fun shell(command:String)=inst.uiAutomation.executeShellCommand(command).use {p->FileInputStream(p.fileDescriptor).use {String(it.readBytes())}}
    private fun finger(node:AccessibilityNodeInfo){
        inst.uiAutomation.waitForIdle(250,4000);node.refresh();val r=Rect();node.getBoundsInScreen(r)
        check(node.isEnabled&&node.isVisibleToUser&&!r.isEmpty)
        val p=MotionEvent.PointerProperties().apply {id=0;toolType=MotionEvent.TOOL_TYPE_FINGER}
        val c=MotionEvent.PointerCoords().apply {x=r.exactCenterX();y=r.exactCenterY();pressure=1f;size=1f}
        val down=SystemClock.uptimeMillis()
        fun event(action:Int)=MotionEvent.obtain(down,SystemClock.uptimeMillis(),action,1,arrayOf(p),arrayOf(c),0,0,1f,1f,0,0,InputDevice.SOURCE_TOUCHSCREEN,0)
        val e=event(MotionEvent.ACTION_DOWN);try{assertTrue(inst.uiAutomation.injectInputEvent(e,true));Thread.sleep(60)}finally{e.recycle();c.pressure=0f;val up=event(MotionEvent.ACTION_UP);try{assertTrue(inst.uiAutomation.injectInputEvent(up,true))}finally{up.recycle()}}
        Thread.sleep(250)
    }
    private fun click(text:String){
        var action:AccessibilityNodeInfo?=null
        var selected=false
        // DocumentsUI can expose the old non-clickable Downloads heading while
        // its roots drawer is still animating. Wait for an actual action rather
        // than treating the first matching label as an actionable destination.
        waitFor("No action for $text"){
            for(n in nodes().filter {it.text?.toString()==text||it.contentDescription?.toString()==text}){
                var p:AccessibilityNodeInfo?=n
                while(p!=null&&!p.isClickable&&!p.isSelected)p=p.parent
                if(p?.isSelected==true&&!p.isClickable){selected=true;return@waitFor true}
                if(p?.isClickable==true&&p.isEnabled&&p.isVisibleToUser){action=p;return@waitFor true}
            }
            false
        }
        if(!selected)finger(checkNotNull(action))
    }
    private fun setText(node:AccessibilityNodeInfo,text:String){assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,Bundle().apply {putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,text)}))}
    private fun config():JSONObject {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish")){"Owned emulator only"}
        return JSONObject(file("config.json").readText()).also {check(it.optBoolean("fixture")&&it.getString("origin")=="https://hub.example.com"&&it.getString("worker")=="qa-cf-native-image-only")}
    }
    private fun launch(c:JSONObject){
        assertEquals(c.getString("version"),inst.targetContext.packageManager.getPackageInfo(target,0).versionName)
        assertEquals(0,inst.targetContext.packageManager.getApplicationInfo(target,0).flags and ApplicationInfo.FLAG_DEBUGGABLE)
        assertTrue(shell("am start -W -f 0x14000000 -n $target/cn.oxfactory.mobile.preview.AppActivity").contains("Status: ok"))
    }
    private fun result(name:String,vararg values:Pair<String,Any>){file(name).writeText(JSONObject().apply {values.forEach {(k,v)->put(k,v)}}.toString())}
    private fun viewer(timeout:Long){
        waitFor("Public image did not open in the test-only URI viewer",timeout){
            if(find("图片验收失败")!=null)throw AssertionError("URI image bytes/hash verification failed")
            if(find("50 MiB 验收图片")!=null)return@waitFor true
            // The chosen app's non-clickable window title has the same label.
            // Only interact with the system resolver, never click that title.
            if(find("牛马工厂图片验收")?.packageName?.toString() in listOf("android","com.android.intentresolver")){
                click("牛马工厂图片验收")
                listOf("Just once","JUST ONCE","仅此一次","仅一次").firstOrNull {find(it)!=null}?.let {click(it)}
            }
            // Android's second-open resolver promotes the prior selection and
            // uses the application label in "Open with ...", not the activity
            // label from the first chooser. Confirm only our test viewer is
            // preselected; never blindly accept Photos/another default app.
            val ownViewerPreselected=nodes().any {
                it.packageName?.toString() in listOf("android","com.android.intentresolver") &&
                    it.text?.toString()?.replace(Regex("\\s+"),"")?.startsWith("Openwith牛马工厂测试驱动")==true
            }
            if(ownViewerPreselected)listOf("Just once","JUST ONCE","仅此一次","仅一次").firstOrNull {find(it)!=null}?.let {click(it)}
            find("50 MiB 验收图片")!=null
        }
    }
    @Test fun connectPickAndStartSingleSyntheticSend(){
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
        val input=File(inst.targetContext.filesDir,"qa-public-image-input.json")
        val c=JSONObject(input.readText());input.delete();val code=c.getString("code");c.remove("code");file("config.json").writeText(c.toString());config();launch(c)
        waitFor("Fresh release login missing"){find("连接工厂")!=null}
        setText(nodes().first {it.isEditable},c.getString("origin"));setText(nodes().last {it.isEditable},code);click("连接工厂")
        waitFor("Fresh scoped login did not finish"){find("连接工厂")==null&&find("员工")!=null}
        result("login.json","freshLoginObserved" to true)
        click("员工");waitFor("Single-device fixture worker missing"){find(c.getString("name"))!=null};click(c.getString("name"))
        waitFor("Composer missing"){find("更多发送选项")!=null}
        setText(nodes().first {it.isEditable},"公网图片验收：仅合成图片，无模型调用")
        click("更多发送选项");click("添加图片")
        waitFor("Actual Android DocumentsUI missing"){nodes().any {it.packageName?.toString()?.contains("documentsui")==true}}
        val image=c.getString("imageName")
        if(find(image)==null){
            listOf("Show roots","显示根目录","显示根路径").firstOrNull {find(it)!=null}?.let {click(it);click(listOf("Downloads","下载").first {find(it)!=null})}
            nodes().mapNotNull {it.contentDescription?.toString()}.firstOrNull {it.lowercase() in listOf("list view","show list","switch to list view","列表视图","显示列表")}?.let {click(it)}
        }
        waitFor("Exact 50 MiB fixture file missing"){find(image)!=null}
        val item=checkNotNull(find(image));check(item.packageName.toString().contains("documentsui"));finger(item)
        waitFor("Real picker import failed"){find("移除图片")!=null&&find(image)!=null};screenshot("selected-50m")
        click("发送");click("返回员工");click("设置")
        waitFor("Send blocked navigation"){find("关于牛马工厂")!=null};screenshot("settings-during-upload")
        click("发送记录");waitFor("Pending upload record missing"){find("准备发送")!=null||find("发送中")!=null||find("已送达")!=null}
        screenshot("pending-upload");result("send-started.json","systemPicker" to true,"selectedBytes" to c.getLong("imageBytes"),"leftChatWithoutWaiting" to true)
    }
    @Test fun awaitDeliveryAndVerifyPublicImageBytes(){
        val c=config();val start=System.currentTimeMillis()
        waitFor("Signed upload failed or did not finish",15*60_000L){
            if(find("图片上传中断")!=null||find("未发送")!=null||find("待核对")!=null)throw AssertionError("Public send did not complete cleanly")
            find("已送达")!=null
        }
        screenshot("delivered")
        // The sending record now opens its own question/answer rather than
        // navigating the main chat. Exercise that path, then return explicitly
        // to the synthetic employee for the image/cache-restart acceptance.
        click("公网图片验收：仅合成图片，无模型调用")
        waitFor("Scoped delivery detail missing"){find("本条对话")!=null&&find(c.getString("imageName"))!=null}
        click("返回发送记录");shell("input keyevent KEYCODE_BACK")
        click("员工");click(c.getString("name"))
        waitFor("Received attachment missing in conversation"){find(c.getString("imageName"))!=null};screenshot("delivered-chat")
        click(c.getString("imageName"));viewer(15*60_000L)
        val v=JSONObject(file("viewed.json").readText());assertEquals(1,v.getInt("opens"));assertEquals(c.getString("imageSha256"),v.getString("sha256"));assertEquals(c.getLong("imageBytes"),v.getLong("bytes"))
        screenshot("public-image-viewer");result("online.json","completePublicBytesVerified" to true,"bytes" to v.getLong("bytes"),"sha256" to v.getString("sha256"),"elapsedMs" to System.currentTimeMillis()-start)
        shell("input keyevent KEYCODE_BACK");waitFor("Return to own conversation failed"){find("返回员工")!=null}
    }
    @Test fun restartedAppReopensImageWithoutConnector(){
        val c=config();val start=System.currentTimeMillis();launch(c)
        waitFor("Cached fixture directory missing"){find(c.getString("name"))!=null};if(find("返回员工")==null)click(c.getString("name"))
        waitFor("Cached attachment missing after process restart"){find(c.getString("imageName"))!=null};click(c.getString("imageName"));viewer(20000)
        val v=JSONObject(file("viewed.json").readText());assertEquals(2,v.getInt("opens"));assertEquals(c.getString("imageSha256"),v.getString("sha256"))
        screenshot("cached-image-after-restart");result("offline.json","cachedBytesVerifiedAfterProcessRestart" to true,"elapsedMs" to System.currentTimeMillis()-start)
        shell("input keyevent KEYCODE_BACK");waitFor("Return after cached view failed"){find("返回员工")!=null}
    }
    @Test fun logoutOnlyFreshFixtureSession(){
        val c=config();launch(c)
        if(find("50 MiB 验收图片")!=null)shell("input keyevent KEYCODE_BACK")
        if(find("返回员工")!=null)click("返回员工")
        if(find("连接工厂")==null){
            // Dismiss only a leftover test-owned outbox/chooser before Settings.
            if(find("设置")==null)shell("input keyevent KEYCODE_BACK")
            click("设置");click("退出当前登录");click("退出");waitFor("Own fixture logout did not finish"){find("连接工厂")!=null}
        }
        result("logout.json","ownFixtureLoggedOut" to true)
    }
}
