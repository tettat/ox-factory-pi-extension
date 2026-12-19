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

/** Black-box original-signed product. Host alone terminates our disposable
 * emulator's product process between phases; this driver never edits app data. */
@RunWith(AndroidJUnit4::class)
class ReleasePreuploadRecoveryUiTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private val pkg="cn.oxfactory.mobile"
    private val draft="选图预上传重开验收：先不发送"
    private fun file(name:String)=File(inst.targetContext.filesDir,"qa-preupload-recovery/$name").apply {parentFile!!.mkdirs()}
    private fun nodes():List<AccessibilityNodeInfo>{
        val all=mutableListOf<AccessibilityNodeInfo>()
        fun walk(n:AccessibilityNodeInfo?){if(n==null)return;all+=n;for(i in 0 until n.childCount)walk(n.getChild(i))}
        val root=inst.uiAutomation.rootInActiveWindow;root?.refresh();walk(root);return all
    }
    private fun find(label:String)=nodes().firstOrNull {it.text?.toString()==label||it.contentDescription?.toString()==label}
    private fun screenshot(name:String){inst.uiAutomation.takeScreenshot()?.let {b->file("$name.png").outputStream().use {b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()}}
    private fun waitFor(label:String,timeout:Long=45000,test:()->Boolean){val end=System.currentTimeMillis()+timeout;while(System.currentTimeMillis()<end){if(test())return;Thread.sleep(150)};screenshot("failure");throw AssertionError(label)}
    private fun shell(s:String)=inst.uiAutomation.executeShellCommand(s).use {p->FileInputStream(p.fileDescriptor).use {String(it.readBytes())}}
    private fun finger(n:AccessibilityNodeInfo){
        n.refresh();val r=Rect();n.getBoundsInScreen(r);check(n.isVisibleToUser&&n.isEnabled&&!r.isEmpty)
        val p=MotionEvent.PointerProperties().apply {id=0;toolType=MotionEvent.TOOL_TYPE_FINGER}
        val c=MotionEvent.PointerCoords().apply {x=r.exactCenterX();y=r.exactCenterY();pressure=1f;size=1f}
        val down=SystemClock.uptimeMillis()
        for(action in listOf(MotionEvent.ACTION_DOWN,MotionEvent.ACTION_UP)){
            if(action==MotionEvent.ACTION_UP)c.pressure=0f
            val e=MotionEvent.obtain(down,SystemClock.uptimeMillis(),action,1,arrayOf(p),arrayOf(c),0,0,1f,1f,0,0,InputDevice.SOURCE_TOUCHSCREEN,0)
            try{assertTrue(inst.uiAutomation.injectInputEvent(e,true));Thread.sleep(60)}finally{e.recycle()}
        };Thread.sleep(350)
    }
    private fun click(label:String){
        var chosen:AccessibilityNodeInfo?=null;var selected=false
        waitFor("No action for $label"){
            for(n in nodes().filter {it.text?.toString()==label||it.contentDescription?.toString()==label}){
                var a:AccessibilityNodeInfo?=n;while(a!=null&&!a.isClickable&&!a.isSelected)a=a.parent
                if(a?.isSelected==true){selected=true;return@waitFor true}
                if(a?.isClickable==true&&a.isVisibleToUser&&a.isEnabled){chosen=a;return@waitFor true}
            };false
        };if(!selected)finger(checkNotNull(chosen))
    }
    private fun setText(n:AccessibilityNodeInfo,text:String){assertTrue(n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,Bundle().apply {putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,text)}));Thread.sleep(250)}
    private fun save(name:String,vararg pairs:Pair<String,Any>){file(name).writeText(JSONObject().apply{pairs.forEach{(k,v)->put(k,v)}}.toString())}
    private fun config():JSONObject {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish")){"Owned emulator only"}
        return JSONObject(file("config.json").readText()).also{check(it.optBoolean("fixture")&&it.getString("worker")=="qa-image-network-only"&&it.getString("origin")=="http://192.168.50.10:28794"&&it.getString("fault")=="hold-receipt")}
    }
    private fun launch(c:JSONObject){
        assertEquals(c.getString("version"),inst.targetContext.packageManager.getPackageInfo(pkg,0).versionName)
        assertEquals(0,inst.targetContext.packageManager.getApplicationInfo(pkg,0).flags and ApplicationInfo.FLAG_DEBUGGABLE)
        assertTrue(shell("am start -W -f 0x14000000 -n $pkg/cn.oxfactory.mobile.preview.AppActivity").contains("Status: ok"))
    }
    private fun openWorker(){
        click("员工");waitFor("Fixture worker missing"){nodes().any{it.text?.toString()?.startsWith("隔离测试员工")==true}}
        click(nodes().first{it.text?.toString()?.startsWith("隔离测试员工")==true}.text.toString())
        waitFor("Composer missing"){find("更多发送选项")!=null}
    }
    @Test fun selectWithoutSendingAndLeaveInBackground(){
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
        val input=File(inst.targetContext.filesDir,"qa-preupload-recovery-input.json")
        val c=JSONObject(input.readText());input.delete()
        val code=c.getString("code");c.remove("code");file("config.json").writeText(c.toString());config();launch(c)
        waitFor("Fresh login missing"){find("连接工厂")!=null}
        setText(nodes().first{it.isEditable},c.getString("origin"));setText(nodes().last{it.isEditable},code);click("连接工厂")
        waitFor("Login did not finish"){find("连接工厂")==null&&find("员工")!=null};save("login.json","freshLoginObserved" to true)
        openWorker();setText(nodes().first{it.isEditable},draft);click("更多发送选项");click("添加图片")
        waitFor("System picker missing"){nodes().any{it.packageName?.toString()?.contains("documentsui")==true}}
        val image=c.getString("imageName")
        if(find(image)==null)listOf("Show roots","显示根目录","显示根路径").firstOrNull{find(it)!=null}?.let{click(it);click(listOf("Downloads","下载").first{find(it)!=null})}
        nodes().mapNotNull{it.contentDescription?.toString()}.firstOrNull{it.lowercase() in listOf("list view","show list","switch to list view","列表视图","显示列表")}?.let{click(it)}
        waitFor("Own synthetic image missing"){find(image)!=null};finger(checkNotNull(find(image)))
        waitFor("Thumbnail not selected"){find("移除图片")!=null&&find("查看图片")!=null};screenshot("selected-uploading")
        click("返回员工");click("设置");waitFor("Preupload blocked navigation"){find("关于牛马工厂")!=null};screenshot("settings-uploading")
        shell("input keyevent KEYCODE_HOME")
        save("selected.json","realSystemPicker" to true,"sendPressed" to false,"backgrounded" to true)
    }
    @Test fun restartedProcessRestoresDraftAndPreupload(){
        val c=config();launch(c)
        waitFor("Login/cache did not recover"){find("员工")!=null};assertNull(find("连接工厂"));openWorker()
        waitFor("Draft text lost after process death"){nodes().any{it.isEditable&&it.text?.toString()==draft}}
        waitFor("Selected thumbnail lost after process death"){find("移除图片")!=null&&find("查看图片")!=null}
        waitFor("Preupload did not recover automatically",90000){
            if(find("重试上传")!=null)throw AssertionError("Preupload did not automatically resume")
            find("已上传")!=null
        }
        assertEquals(1,nodes().count{it.contentDescription?.toString()=="移除图片"});screenshot("restored-before-send")
        save("restored.json","draftRestored" to true,"selectedImageRestored" to true,"preuploadedBeforeSend" to true,"sendPressed" to false,"reloginRequired" to false)
    }
    @Test fun sendOnlyAfterRecoveryAndSeeInlineImage(){
        launch(config());waitFor("Restored composer not ready for explicit send"){find("已上传")!=null}
        click("发送");click("返回员工");click("设置");click("发送记录")
        waitFor("Recovered image send did not finish"){find("已送达")!=null};click(draft)
        waitFor("Delivery image missing"){find("本条对话")!=null&&find("查看图片")!=null};screenshot("sent-after-recovery")
        click("查看图片");waitFor("Native viewer missing"){find("关闭图片")!=null};assertEquals(pkg,inst.uiAutomation.rootInActiveWindow.packageName.toString());screenshot("viewer-after-recovery")
        click("关闭图片");save("sent.json","explicitSend" to true,"inlineImage" to true,"inAppViewer" to true)
    }
    @Test fun logoutOwnFixture(){
        launch(config());if(find("关闭图片")!=null)click("关闭图片")
        if(find("返回发送记录")!=null)click("返回发送记录")
        if(find("返回员工")!=null)click("返回员工")
        repeat(4){if(find("设置")==null&&find("连接工厂")==null){shell("input keyevent KEYCODE_BACK");Thread.sleep(350)}}
        if(find("连接工厂")==null){click("设置");click("退出当前登录");click("退出");waitFor("Own logout incomplete"){find("连接工厂")!=null}}
        save("logout.json","ownFixtureLoggedOut" to true)
    }
}
