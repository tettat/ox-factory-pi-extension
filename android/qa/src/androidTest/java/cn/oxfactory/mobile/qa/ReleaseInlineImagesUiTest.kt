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

/** Independent ordinary UI driver. Does not link product code or read product
 * private state. Uses the real picker and in-app viewer of the signed APK. */
@RunWith(AndroidJUnit4::class)
class ReleaseInlineImagesUiTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private val pkg="cn.oxfactory.mobile"
    private fun file(name:String)=File(inst.targetContext.filesDir,"qa-inline-release/$name").apply {parentFile!!.mkdirs()}
    private fun nodes():List<AccessibilityNodeInfo>{
        val rows=mutableListOf<AccessibilityNodeInfo>()
        fun visit(n:AccessibilityNodeInfo?){if(n==null)return;rows.add(n);for(i in 0 until n.childCount)visit(n.getChild(i))}
        val root=inst.uiAutomation.rootInActiveWindow;root?.refresh();visit(root);return rows
    }
    private fun find(label:String)=nodes().firstOrNull {it.text?.toString()==label||it.contentDescription?.toString()==label}
    private fun screenshot(name:String){inst.uiAutomation.takeScreenshot()?.let {b->file("$name.png").outputStream().use {b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()}}
    private fun waitFor(label:String,test:()->Boolean){val end=System.currentTimeMillis()+45000;while(System.currentTimeMillis()<end){if(test())return;Thread.sleep(150)};screenshot("failure");throw AssertionError(label)}
    private fun finger(n:AccessibilityNodeInfo){
        n.refresh();val rect=Rect();n.getBoundsInScreen(rect);check(n.isVisibleToUser&&n.isEnabled&&!rect.isEmpty)
        val p=MotionEvent.PointerProperties().apply {id=0;toolType=MotionEvent.TOOL_TYPE_FINGER}
        val c=MotionEvent.PointerCoords().apply {x=rect.exactCenterX();y=rect.exactCenterY();pressure=1f;size=1f}
        val at=SystemClock.uptimeMillis()
        for(action in listOf(MotionEvent.ACTION_DOWN,MotionEvent.ACTION_UP)) {
            if(action==MotionEvent.ACTION_UP)c.pressure=0f
            val event=MotionEvent.obtain(at,SystemClock.uptimeMillis(),action,1,arrayOf(p),arrayOf(c),0,0,1f,1f,0,0,InputDevice.SOURCE_TOUCHSCREEN,0)
            try {assertTrue(inst.uiAutomation.injectInputEvent(event,true));Thread.sleep(60)}finally{event.recycle()}
        };Thread.sleep(350)
    }
    private fun click(label:String){
        var action:AccessibilityNodeInfo?=null
        var selected=false
        waitFor("No action for $label"){
            for(n in nodes().filter {it.text?.toString()==label||it.contentDescription?.toString()==label}){
                var p:AccessibilityNodeInfo?=n;while(p!=null&&!p.isClickable&&!p.isSelected)p=p.parent
                if(p?.isSelected==true){selected=true;return@waitFor true}
                if(p?.isClickable==true&&p.isVisibleToUser&&p.isEnabled){action=p;return@waitFor true}
            };false
        };if(!selected)finger(checkNotNull(action))
    }
    private fun setText(n:AccessibilityNodeInfo,text:String){assertTrue(n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,Bundle().apply {putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,text)}));Thread.sleep(250)}
    private fun shell(command:String)=inst.uiAutomation.executeShellCommand(command).use {p->FileInputStream(p.fileDescriptor).use {String(it.readBytes())}}
    private fun verifyViewerPixels(spec:JSONObject):JSONObject {
        val width=spec.getInt("width");val height=spec.getInt("height");check(width in 1..4096&&height in 1..4096)
        var proof=JSONObject()
        waitFor("Image orientation, transparency or painted colors did not match fixture") {
            val node=find("图片预览") ?: return@waitFor false
            val rect=Rect();node.getBoundsInScreen(rect)
            val bitmap=inst.uiAutomation.takeScreenshot() ?: return@waitFor false
            try {
                val fit=minOf(rect.width().toFloat()/width,rect.height().toFloat()/height)
                val left=rect.exactCenterX()-width*fit/2;val top=rect.exactCenterY()-height*fit/2
                val samples=spec.getJSONArray("samples");val actual=org.json.JSONArray();var matches=fit>0
                for(i in 0 until samples.length()) {
                    val point=samples.getJSONObject(i);val nx=point.getDouble("x");val ny=point.getDouble("y")
                    check(nx in 0.1..0.9&&ny in 0.1..0.9)
                    val x=(left+nx*width*fit).toInt();val y=(top+ny*height*fit).toInt()
                    if(x !in 0 until bitmap.width||y !in 0 until bitmap.height){matches=false;continue}
                    val p=bitmap.getPixel(x,y);val expected=point.getString("rgb").removePrefix("#").toInt(16)
                    val colorMatches=listOf(16,8,0).all {shift->kotlin.math.abs(((p shr shift) and 255)-((expected shr shift) and 255))<=15}
                    matches=matches&&colorMatches
                    actual.put(JSONObject().put("x",x).put("y",y).put("rgb",String.format("#%06x",p and 0xffffff)).put("matched",colorMatches))
                }
                proof=JSONObject().put("matched",matches).put("samples",actual).put("expectedWidth",width).put("expectedHeight",height)
                file("viewer-pixels.json").writeText(proof.toString())
                matches
            }finally {bitmap.recycle()}
        }
        return proof
    }
    @Test fun realPickerPreuploadInlineImageAndNativeViewer(){
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish")){"Owned emulator only"}
        val input=File(inst.targetContext.filesDir,"qa-inline-release-input.json");val c=JSONObject(input.readText());input.delete()
        File(inst.targetContext.filesDir,"qa-inline-release").listFiles()?.filter {it.isFile}?.forEach {it.delete()}
        check(c.optBoolean("fixture")&&c.getString("origin")=="http://192.168.50.10:28794"&&c.getString("worker")=="qa-image-network-only")
        assertEquals(c.getString("version"),inst.targetContext.packageManager.getPackageInfo(pkg,0).versionName)
        assertEquals(0,inst.targetContext.packageManager.getApplicationInfo(pkg,0).flags and ApplicationInfo.FLAG_DEBUGGABLE)
        assertTrue(shell("am start -W -f 0x14000000 -n $pkg/cn.oxfactory.mobile.preview.AppActivity").contains("Status: ok"))
        waitFor("Fresh login missing"){find("连接工厂")!=null}
        setText(nodes().first {it.isEditable},c.getString("origin"));setText(nodes().last {it.isEditable},c.getString("code"));c.remove("code");click("连接工厂")
        waitFor("Login did not complete"){find("员工")!=null&&find("连接工厂")==null}
        file("login.json").writeText("{\"freshLoginObserved\":true}")
        var completed=false;var pixelProof:JSONObject?=null
        try {
            click("员工");waitFor("Fixture employee missing"){nodes().any {it.text?.toString()?.startsWith("隔离测试员工")==true}}
            click(nodes().first {it.text?.toString()?.startsWith("隔离测试员工")==true}.text.toString())
            waitFor("Composer missing"){find("更多发送选项")!=null}
            setText(nodes().first {it.isEditable},"签名版图片内联验收")
            click("更多发送选项");click("添加图片")
            waitFor("Real DocumentsUI missing"){nodes().any {it.packageName?.toString()?.contains("documentsui")==true}}
            val image=c.getString("imageName")
            if(find(image)==null){listOf("Show roots","显示根目录","显示根路径").firstOrNull {find(it)!=null}?.let {click(it);click(listOf("Downloads","下载").first {find(it)!=null})}}
            nodes().mapNotNull {it.contentDescription?.toString()}.firstOrNull {it.lowercase() in listOf("list view","show list","switch to list view","列表视图","显示列表") }?.let {click(it)}
            waitFor("Fixture image missing in system picker"){find(image)!=null};finger(checkNotNull(find(image)))
            waitFor("Selected image not painted"){find("移除图片")!=null&&find("查看图片")!=null}
            screenshot("selected-inline")
            waitFor("Image did not preupload before Send"){find("已上传")!=null};screenshot("preuploaded")
            file("preuploaded.json").writeText("{\"preuploadedBeforeSend\":true}")
            click("发送");click("返回员工");click("设置");waitFor("Sending blocked navigation"){find("关于牛马工厂")!=null}
            click("发送记录");waitFor("Send did not finish"){find("已送达")!=null};click("签名版图片内联验收")
            waitFor("This delivery's image missing"){find("本条对话")!=null&&find("查看图片")!=null};screenshot("delivery-inline")
            assertFalse(nodes().any {it.text?.toString() in listOf("1 张图片","1张图片",image)})
            click("查看图片");waitFor("In-app viewer missing"){find("关闭图片")!=null&&find("图片预览")!=null}
            assertEquals(pkg,inst.uiAutomation.rootInActiveWindow.packageName.toString())
            c.optJSONObject("pixelChecks")?.let {pixelProof=verifyViewerPixels(it)}
            screenshot("in-app-viewer")
            click("关闭图片");click("返回发送记录");shell("input keyevent KEYCODE_BACK")
            completed=true
        }catch(e:Throwable){
            file("flow-failure.json").writeText(JSONObject().put("failure",e.message).toString());screenshot("flow-failure");throw e
        }finally {
            if(find("关闭图片")!=null)click("关闭图片")
            if(find("返回发送记录")!=null)click("返回发送记录")
            if(find("返回员工")!=null)click("返回员工")
            repeat(4){if(find("设置")==null){shell("input keyevent KEYCODE_BACK");Thread.sleep(350)}}
            click("设置");click("退出当前登录");click("退出");waitFor("Own session logout failed"){find("连接工厂")!=null}
            file("result.json").writeText(JSONObject().put("passed",completed).put("ownFixtureLoggedOut",true).put("realSystemPicker",true).put("inAppViewer",completed).put("viewerPixels",pixelProof).toString())
        }
    }
}
