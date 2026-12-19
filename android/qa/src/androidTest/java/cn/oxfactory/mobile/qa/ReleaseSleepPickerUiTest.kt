package cn.oxfactory.mobile.qa

import android.content.Intent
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

/** Independent black-box signed APK driver. The host enters real system Doze
 * only between tests, with no product instrumentation or exemption. */
@RunWith(AndroidJUnit4::class)
class ReleaseSleepPickerUiTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private val target="cn.oxfactory.mobile"
    private fun evidence(name:String)=File(inst.targetContext.filesDir,"qa-sleep-picker/$name").apply {parentFile!!.mkdirs()}
    private fun nodes():List<AccessibilityNodeInfo> {
        val rows=mutableListOf<AccessibilityNodeInfo>()
        fun visit(n:AccessibilityNodeInfo?){if(n==null)return;rows.add(n);for(i in 0 until n.childCount)visit(n.getChild(i))}
        val root=inst.uiAutomation.rootInActiveWindow;root?.refresh();visit(root);return rows
    }
    private fun find(text:String)=nodes().firstOrNull {it.text?.toString()==text||it.contentDescription?.toString()==text}
    private fun waitFor(message:String,check:()->Boolean) {
        val end=System.currentTimeMillis()+45000
        while(System.currentTimeMillis()<end){if(check())return;Thread.sleep(150)}
        screenshot("failure");throw AssertionError(message)
    }
    private fun shell(command:String)=inst.uiAutomation.executeShellCommand(command).use {p->FileInputStream(p.fileDescriptor).use {String(it.readBytes())}}
    private fun click(text:String) {
        waitFor("Missing $text"){find(text)!=null};var chosen:AccessibilityNodeInfo?=null
        for(n in nodes().filter {it.text?.toString()==text||it.contentDescription?.toString()==text}){
            var p:AccessibilityNodeInfo?=n;while(p!=null&&!p.isClickable)p=p.parent;if(p!=null){chosen=p;break}
        }
        val rect=Rect();checkNotNull(chosen).getBoundsInScreen(rect);shell("input tap ${rect.centerX()} ${rect.centerY()}");Thread.sleep(300)
    }
    private fun setText(node:AccessibilityNodeInfo,text:String){assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,Bundle().apply {putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,text)}));Thread.sleep(200)}
    private fun config():JSONObject {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish")){"Owned emulator only"}
        return JSONObject(evidence("config.json").readText()).also {
            check(it.optBoolean("fixture")&&it.optString("origin")=="http://192.168.50.10:28798"&&it.optString("worker")=="qa-sleep-picker-only")
        }
    }
    private fun launch(version:String) {
        assertEquals(version,inst.targetContext.packageManager.getPackageInfo(target,0).versionName)
        assertFalse(inst.targetContext.packageManager.getApplicationInfo(target,0).flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0)
        // Shell launch avoids background-activity-start restrictions on this
        // separate driver after DocumentsUI owns the foreground. CLEAR_TOP is
        // test-only and also dismisses a leftover fixture picker during cleanup.
        assertTrue(shell("am start -W -f 0x14000000 -n $target/cn.oxfactory.mobile.preview.AppActivity").contains("Status: ok"))
    }
    private fun screenshot(name:String){inst.uiAutomation.takeScreenshot()?.let {b->evidence("$name.png").outputStream().use {b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()}}
    private fun result(name:String,vararg fields:Pair<String,Any>){evidence(name).writeText(JSONObject().apply {fields.forEach {(k,v)->put(k,v)}}.toString())}

    /** Android 11's shell `input tap` leaves the pointer tool type UNKNOWN.
     * DocumentsUI's selection tracker accepts FINGER/STYLUS, so source alone
     * is insufficient. Use an actual finger event on the exact filename bounds. */
    private fun fingerTapFile(name:String) {
        // Filename presence can precede RecyclerView's layout/animation. A tap
        // on that early bound can target the previous row when the list changes.
        inst.uiAutomation.waitForIdle(300,5000)
        val node=checkNotNull(find(name));node.refresh()
        val bounds=Rect();node.getBoundsInScreen(bounds)
        check(node.packageName.toString().contains("documentsui")&&node.isEnabled&&node.isVisibleToUser&&!bounds.isEmpty)
        screenshot("picker-before-tap")
        result("picker-tap.json","name" to name,"bounds" to bounds.toShortString(),"window" to node.windowId,"toolType" to "FINGER")
        val properties=MotionEvent.PointerProperties().apply {id=0;toolType=MotionEvent.TOOL_TYPE_FINGER}
        val coords=MotionEvent.PointerCoords().apply {x=bounds.exactCenterX();y=bounds.exactCenterY();pressure=1f;size=1f}
        val downTime=SystemClock.uptimeMillis()
        fun event(action:Int)=MotionEvent.obtain(downTime,SystemClock.uptimeMillis(),action,1,arrayOf(properties),arrayOf(coords),0,0,1f,1f,0,0,InputDevice.SOURCE_TOUCHSCREEN,0)
        val down=event(MotionEvent.ACTION_DOWN)
        try {assertTrue(inst.uiAutomation.injectInputEvent(down,true));Thread.sleep(80)}
        finally {down.recycle();coords.pressure=0f;val up=event(MotionEvent.ACTION_UP);try{assertTrue(inst.uiAutomation.injectInputEvent(up,true))}finally{up.recycle()}}
    }

    private fun openPickerAtFile(name:String) {
        if(find("添加图片")==null)click("更多发送选项")
        click("添加图片")
        waitFor("DocumentsUI missing"){nodes().any {it.packageName?.toString()?.contains("documentsui")==true}}
        if(find(name)==null){
            listOf("Show roots","显示根目录","显示根路径").firstOrNull {find(it)!=null}?.let {click(it);click(listOf("Downloads","下载").first {find(it)!=null})}
            nodes().mapNotNull {it.contentDescription?.toString()}.firstOrNull {it.lowercase() in listOf("list view","show list","switch to list view","列表视图","显示列表")}?.let {click(it)}
        }
        waitFor("Exact fixture image missing: $name"){find(name)!=null}
    }

    @Test fun android11LegacyTouchHasUnknownToolType() {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
        val time=SystemClock.uptimeMillis()
        val legacy=MotionEvent.obtain(time,time,MotionEvent.ACTION_DOWN,10f,10f,0)
        try {
            legacy.source=InputDevice.SOURCE_TOUCHSCREEN
            assertEquals(MotionEvent.TOOL_TYPE_UNKNOWN,legacy.getToolType(0))
        } finally {legacy.recycle()}
    }

    @Test fun seedOldSignedAppWithoutOpeningConversation() {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
        val input=File(inst.targetContext.filesDir,"qa-sleep-picker-input.json")
        val c=JSONObject(input.readText());input.delete();val code=c.getString("code");c.remove("code")
        evidence("config.json").writeText(c.toString());config();launch(c.getString("oldVersion"))
        waitFor("Old signed app login missing"){find("连接工厂")!=null}
        setText(nodes().first {it.isEditable},c.getString("origin"));setText(nodes().last {it.isEditable},code);click("连接工厂")
        waitFor("Fixture list missing"){find("节电选图测试员工")!=null}
        assertNull(find("返回员工"));result("seed.json","oldVersion" to c.getString("oldVersion"),"openedConversation" to false)
    }
    @Test fun upgradedAppRecoversAfterDozeWithoutOpeningConversation() {
        val c=config();val start=System.currentTimeMillis();launch(c.getString("newVersion"))
        waitFor("Post-Doze directory did not recover"){find("节电期间的新结果")!=null}
        assertNull(find("连接工厂"));assertNull(find("返回员工"));screenshot("doze-resumed-list")
        result("resumed.json","version" to c.getString("newVersion"),"sameLogin" to true,"openedConversation" to false,"elapsedMs" to System.currentTimeMillis()-start)
    }
    @Test fun offlineRestartReadsPrefetchedBodyAndUsesRealSystemPicker() {
        val c=config();launch(c.getString("newVersion"))
        waitFor("Offline employee cache missing"){find("节电选图测试员工")!=null};click("节电选图测试员工")
        waitFor("Completed full reply was not persisted before opening"){find("睡眠期间生成的完整答复，恢复后无需点开就保存。")!=null}
        waitFor("Old signed process did not end"){find("已结束")!=null&&find("休眠前已保存的公开过程")!=null}
        assertNull(find("正在思考"));assertNull(find("读取完整结果"));screenshot("offline-terminal")
        setText(nodes().first {it.isEditable},"系统选图后保留草稿，不发送")
        click("更多发送选项");click("添加图片")
        waitFor("Android DocumentsUI did not open"){nodes().any {it.packageName?.toString()?.contains("documentsui")==true}}
        val name=c.getString("imageName")
        if(find(name)==null){
            val roots=listOf("Show roots","显示根目录","显示根路径").firstOrNull {find(it)!=null}
            if(roots!=null){click(roots);click(listOf("Downloads","下载").first {find(it)!=null})}
        }
        // DocumentsUI's image grid may intentionally omit filenames from its
        // accessibility nodes. Use the system's own list view, never coordinates
        // guessed from thumbnails (there may be unrelated fixture images).
        if(find(name)==null){
            val list=nodes().mapNotNull {it.contentDescription?.toString()}.firstOrNull {
                it.lowercase() in listOf("list view","show list","switch to list view","列表视图","显示列表")
            }
            if(list!=null)click(list)
        }
        waitFor("Fixture image absent from system picker"){find(name)!=null};screenshot("system-picker")
        // DocumentsUI handles row taps in its list container without exposing a
        // clickable ancestor for the filename. Tap the exact visible filename's
        // measured bounds, not an unrelated image or a guessed screen position.
        val fileNode=checkNotNull(find(name));check(fileNode.packageName.toString().contains("documentsui"))
        fileNode.refresh()
        val fileBounds=Rect();fileNode.getBoundsInScreen(fileBounds);check(!fileBounds.isEmpty)
        val ancestors=org.json.JSONArray();var parent:AccessibilityNodeInfo?=fileNode
        while(parent!=null){val bounds=Rect();parent.getBoundsInScreen(bounds);ancestors.put(JSONObject().put("bounds",bounds.toShortString()).put("id",parent.viewIdResourceName).put("clickable",parent.isClickable).put("focusable",parent.isFocusable).put("visible",parent.isVisibleToUser));parent=parent.parent}
        result("picker-target.json","bounds" to fileBounds.toShortString(),"ancestors" to ancestors)
        fingerTapFile(name)
        waitFor("System image was not imported"){find("移除图片")!=null&&find("更多发送选项")!=null}
        assertNotNull(find("系统选图后保留草稿，不发送"));screenshot("image-staged")
        if(find("添加图片")==null)click("更多发送选项")
        click("添加图片");waitFor("Second system picker missing"){nodes().any {it.packageName?.toString()?.contains("documentsui")==true}}
        shell("input keyevent KEYCODE_BACK")
        waitFor("Cancel removed prior draft or attachment"){find("移除图片")!=null&&find("系统选图后保留草稿，不发送")!=null}
        result("offline-picker.json","offlineFullBody" to true,"oldProcessEnded" to true,"realSystemPicker" to true,"cancelPreservedDraftAndImage" to true,"sentMessages" to 0)
    }
    @Test fun offlineRestartReadsPrefetchedBodyOnly() {
        val c=config();launch(c.getString("newVersion"))
        waitFor("Offline employee cache missing"){find("节电选图测试员工")!=null};click("节电选图测试员工")
        waitFor("Complete prefetched answer missing offline"){find("睡眠期间生成的完整答复，恢复后无需点开就保存。")!=null}
        waitFor("Cached process did not end"){find("已结束")!=null&&find("休眠前已保存的公开过程")!=null}
        assertNull(find("正在思考"));assertNull(find("读取完整结果"));screenshot("offline-terminal")
        result("offline-body.json","offlineFullBody" to true,"oldProcessEnded" to true,"pickerVerified" to false)
    }
    /** Focused diagnostics: no Doze, upgrade or long transport cycle. End the
     * instrumentation with DocumentsUI visible so host-side input can be compared
     * with the failed in-instrumentation tap. No file is selected or message sent. */
    @Test fun beginFocusedSystemPicker() {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
        val input=File(inst.targetContext.filesDir,"qa-sleep-picker-input.json")
        val c=JSONObject(input.readText());input.delete();val code=c.getString("code");c.remove("code")
        evidence("config.json").writeText(c.toString());config();launch(c.getString("newVersion"))
        waitFor("Fixture login missing"){find("连接工厂")!=null}
        setText(nodes().first {it.isEditable},c.getString("origin"));setText(nodes().last {it.isEditable},code);click("连接工厂")
        waitFor("Fixture employee missing"){find("节电选图测试员工")!=null};click("节电选图测试员工")
        waitFor("Fixture process missing"){find("休眠前已保存的公开过程")!=null}
        setText(nodes().first {it.isEditable},"系统选图后保留草稿，不发送")
        click("更多发送选项");click("添加图片")
        waitFor("DocumentsUI missing"){nodes().any {it.packageName?.toString()?.contains("documentsui")==true}}
        if(find(c.getString("imageName"))==null){
            listOf("Show roots","显示根目录","显示根路径").firstOrNull {find(it)!=null}?.let {click(it);click(listOf("Downloads","下载").first {find(it)!=null})}
            nodes().mapNotNull {it.contentDescription?.toString()}.firstOrNull {it.lowercase() in listOf("list view","show list","列表视图")}?.let {click(it)}
        }
        waitFor("Fixture filename missing"){find(c.getString("imageName"))!=null}
        val rows=org.json.JSONArray()
        nodes().filter {it.packageName?.toString()?.contains("documentsui")==true}.forEach {n->
            val b=Rect();n.getBoundsInScreen(b)
            rows.put(JSONObject().put("id",n.viewIdResourceName).put("text",n.text?.toString()).put("description",n.contentDescription?.toString())
                .put("bounds",b.toShortString()).put("clickable",n.isClickable).put("enabled",n.isEnabled).put("focusable",n.isFocusable).put("focused",n.isFocused).put("selected",n.isSelected))
        }
        result("focused-picker-open.json","phase" to "awaiting_host_diagnostics","nodes" to rows)
        screenshot("focused-picker-open")
    }
    @Test fun focusedFingerInputSelectsTheImageAndCancelKeepsIt() {
        val c=config();launch(c.getString("newVersion"))
        waitFor("Fixture chat unavailable"){find("返回员工")!=null||find("节电选图测试员工")!=null}
        if(find("返回员工")==null)click("节电选图测试员工")
        waitFor("Composer missing"){find("更多发送选项")!=null}
        val name=c.getString("imageName")
        openPickerAtFile(name);fingerTapFile(name)
        waitFor("Finger selection did not return/import"){find("移除图片")!=null&&find("更多发送选项")!=null}
        assertNotNull(find("系统选图后保留草稿，不发送"));screenshot("focused-finger-imported")
        if(find("添加图片")==null)click("更多发送选项")
        click("添加图片");waitFor("Second system picker missing"){nodes().any {it.packageName?.toString()?.contains("documentsui")==true}}
        shell("input keyevent KEYCODE_BACK")
        waitFor("Cancellation lost draft or selected image"){find("移除图片")!=null&&find("系统选图后保留草稿，不发送")!=null}
        result("focused-finger-result.json","source" to "SOURCE_TOUCHSCREEN","toolType" to "TOOL_TYPE_FINGER","importObserved" to true,"cancelPreservedDraftAndImage" to true,"sentMessages" to 0)
    }
    @Test fun signedSystemPickerAccepts50MiBAndRejectsOneMoreByte() {
        val c=config();launch(c.getString("newVersion"))
        waitFor("Fixture employee missing"){find("节电选图测试员工")!=null};click("节电选图测试员工")
        waitFor("Composer missing"){find("更多发送选项")!=null}
        setText(nodes().first {it.isEditable},"系统选图后保留草稿，不发送")
        val name=c.getString("imageName");val over=c.getString("overLimitName")
        assertNull(find("移除图片"))
        openPickerAtFile(name);fingerTapFile(name)
        waitFor("Exact 50 MiB image did not import"){find("移除图片")!=null&&find(name)!=null}
        assertNotNull(find("系统选图后保留草稿，不发送"));screenshot("picker-50m-imported")
        openPickerAtFile(over);fingerTapFile(over)
        waitFor("One byte over limit was not rejected"){find("单张图片不能超过 50 MiB")!=null}
        screenshot("picker-over-limit");click("知道了")
        waitFor("Rejected selection removed previous image/draft"){find(name)!=null&&find("系统选图后保留草稿，不发送")!=null}
        assertNull(find(over));assertEquals(1,nodes().count {it.contentDescription?.toString()=="移除图片"})
        openPickerAtFile(over);shell("input keyevent KEYCODE_BACK")
        waitFor("Cancel removed prior image/draft"){find(name)!=null&&find("系统选图后保留草稿，不发送")!=null}
        result("picker-boundary.json","acceptedBytes" to 50L*1024*1024,"rejectedBytes" to 50L*1024*1024+1,
            "priorImageAndDraftPreserved" to true,"cancelPreservedDraftAndImage" to true,"sentMessages" to 0)
    }
    @Test fun secondOfflineRestartPreservesSelectedImageAndDraft() {
        val c=config();launch(c.getString("newVersion"));waitFor("Cached list missing"){find("节电选图测试员工")!=null};click("节电选图测试员工")
        waitFor("Selected image or draft lost after process restart"){find("移除图片")!=null&&find("系统选图后保留草稿，不发送")!=null}
        assertNull(find("连接工厂"));screenshot("picker-after-process-restart")
        result("picker-restart.json","draftAndImageSurvivedProcessRestart" to true)
    }
    @Test fun logoutOnlyTheFixtureSession() {
        val c=config();launch(c.getString("newVersion"));waitFor("App unavailable for own logout"){find("设置")!=null||find("返回员工")!=null||find("连接工厂")!=null}
        if(find("连接工厂")==null){
            if(find("返回员工")!=null)click("返回员工")
            click("设置");click("退出当前登录");click("退出");waitFor("Own logout failed"){find("连接工厂")!=null}
        }
        result("logout.json","ownFixtureLoggedOut" to true)
    }
}
