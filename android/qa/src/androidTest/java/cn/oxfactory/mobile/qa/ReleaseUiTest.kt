package cn.oxfactory.mobile.qa

import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Bundle
import android.graphics.Rect
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.FileInputStream

/** Black-box UI only: a separate test process drives the unchanged, non-debuggable
 * release. No R8 keep rules or production debug permissions are added for the test.
 * Test data stays in this isolated driver's private directory, never in app assets or argv.
 * Use only a clean test emulator. No chat is opened, sent or marked read.
 */
@RunWith(AndroidJUnit4::class)
class ReleaseUiTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private fun requireEmulator() {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish")) {"Never run this session-reset test on a physical phone"}
    }
    private fun evidence(name:String)=File(inst.targetContext.filesDir,"qa-release/$name").apply {parentFile!!.mkdirs()}
    private fun nodes():List<AccessibilityNodeInfo> {
        val all=mutableListOf<AccessibilityNodeInfo>()
        fun walk(n:AccessibilityNodeInfo?) {if(n==null)return;all.add(n);for(i in 0 until n.childCount)walk(n.getChild(i))}
        val root=inst.uiAutomation.rootInActiveWindow;root?.refresh();walk(root);return all
    }
    private fun find(label:String)=nodes().firstOrNull {it.text?.toString()==label || it.contentDescription?.toString()==label}
    private fun waitUntil(message:String,millis:Long=70000,predicate:()->Boolean) {
        val deadline=System.currentTimeMillis()+millis
        while(System.currentTimeMillis()<deadline) {if(predicate())return;Thread.sleep(200)}
        throw AssertionError(message)
    }
    private fun click(label:String) {
        waitUntil("Missing UI: $label",12000){find(label)!=null}
        // Selected navigation destinations intentionally expose no click action.
        // Also skip matching page headings, which have no actionable ancestor.
        var target:AccessibilityNodeInfo?=null
        for(match in nodes().filter {it.text?.toString()==label || it.contentDescription?.toString()==label}) {
            var node:AccessibilityNodeInfo?=match
            while(node!=null && !node.isClickable && !node.isSelected)node=node.parent
            if(node?.isSelected==true || node?.isClickable==true){target=node;break}
        }
        check(target!=null){"Cannot click: $label"}
        // Inject a real tap: cross-process Compose semantics can retain the old
        // selected destination after switching encrypted account scopes.
        val bounds=Rect();target!!.getBoundsInScreen(bounds)
        inst.uiAutomation.executeShellCommand("input tap ${bounds.centerX()} ${bounds.centerY()}").use {
            FileInputStream(it.fileDescriptor).use { stream->stream.readBytes() }
        }
        Thread.sleep(350)
    }
    private fun password(value:String) {
        val field=nodes().filter {it.className?.toString()=="android.widget.EditText"}.last()
        val args=Bundle().apply {putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,value)}
        check(field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,args))
    }
    private fun screenshot(name:String) {
        inst.uiAutomation.takeScreenshot()?.let {b->
            evidence("$name.png").outputStream().use {b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()
        }
    }
    private fun selectEndpoint(shortcut:String,secret:String?=null) {
        click("设置");click("连接与设备");click(shortcut)
        if(secret!=null)password(secret)
        click("连接工厂")
        waitUntil("Connection switch did not finish") {find("连接与设备")!=null && find("已登录")!=null && find("连接工厂")==null}
    }
    private fun checkPortraits(name:String) {
        click("员工")
        waitUntil("Real portraits did not render") {nodes().any {it.contentDescription?.toString()?.endsWith("的头像")==true}}
        assertFalse(nodes().any {it.text?.toString()?.startsWith("Steer accepted for active turn ")==true})
        screenshot(name)
    }
    private fun shell(command:String)=inst.uiAutomation.executeShellCommand(command).use {p->FileInputStream(p.fileDescriptor).use {String(it.readBytes()).trim()}}
    private fun checkNarrowLargeFont() {
        val font=shell("settings get system font_scale")
        val size=Regex("Override size: (\\d+x\\d+)").find(shell("wm size"))?.groupValues?.get(1)
        try {
            shell("wm size 880x1870");shell("settings put system font_scale 2.0")
            waitUntil("Release narrow configuration missing",15000) {
                val c=inst.targetContext.resources.configuration;c.screenWidthDp in 310..330&&c.fontScale>=1.99f&&find("输入缓存")!=null
            }
            Thread.sleep(500)
            val display=inst.targetContext.resources.displayMetrics
            for(text in listOf("输入","输出","输入缓存","30 天")) {
                val bounds=Rect();checkNotNull(find(text)).getBoundsInScreen(bounds)
                assertTrue("Release label clipped: $text",bounds.width()>0&&bounds.height()>0&&bounds.left>=0&&bounds.right<=display.widthPixels&&bounds.bottom<=display.heightPixels)
            }
            val title=nodes().filter {it.text?.toString()=="用量"}.map {n->Rect().also {n.getBoundsInScreen(it)}}.minBy {it.top}
            assertTrue("Release page title became vertical",title.width()>=title.height())
            screenshot("narrow-usage")
            click("员工");waitUntil("Release employee layout missing",12000){find("员工排序")!=null};screenshot("narrow-workers")
        } finally {
            if(font.matches(Regex("[0-9]+(\\.[0-9]+)?")))shell("settings put system font_scale $font") else shell("settings delete system font_scale")
            shell(if(size==null)"wm size reset" else "wm size $size")
            waitUntil("Display configuration did not restore",15000){kotlin.math.abs(inst.targetContext.resources.configuration.fontScale-(font.toFloatOrNull()?:1f))<.02f}
        }
    }
    @Test fun cleanupCurrentQaSession() {
        requireEmulator()
        for(shortcut in listOf("家中局域网","Cloudflare")) {
            if(find("连接工厂")==null){click("设置");click("连接与设备")}
            click(shortcut);click("连接工厂")
            waitUntil("QA saved session not restored"){find("设置")!=null && find("连接工厂")==null}
            click("设置");click("退出当前登录");click("退出")
            waitUntil("Own current QA session not logged out"){find("连接工厂")!=null}
        }
    }
    @Test fun exactReleaseConnectsBothHubsAndSwitchesWithoutPasswords() {
        requireEmulator()
        val file=File(inst.targetContext.filesDir,"qa-release-login.json")
        val input=JSONObject(file.readText());file.delete()
        check(input.optBoolean("cleanEmulator")) {"Clean test emulator opt-in required"}
        val secret=input.getString("code");input.remove("code")
        var cf=false;var lan=false;var step="launch";var failure:Throwable?=null
        try {
            val target="cn.oxfactory.mobile"
            assertFalse(inst.targetContext.packageManager.getApplicationInfo(target,0).flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0)
            val pkg=inst.targetContext.packageManager.getPackageInfo(target,0)
            assertEquals(input.optString("expectedVersion","0.1.2-beta"),pkg.versionName)
            inst.targetContext.startActivity(Intent().setClassName(target,"cn.oxfactory.mobile.preview.AppActivity").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            waitUntil("Release login not shown",15000) {find("连接工厂")!=null}
            step="cloudflare login";click("Cloudflare");password(secret);click("连接工厂")
            waitUntil("Cloudflare login did not finish") {find("员工")!=null && find("连接工厂")==null};cf=true
            step="cloudflare portraits";checkPortraits("cloudflare-workers")
            if(input.optBoolean("verifyUsage")) {
                step="complete usage";click("用量")
                waitUntil("Complete usage trend did not render",110000) {
                    find("趋势")!=null && find("正在刷新")==null && find("当前为电脑用量快照；趋势暂未取得。") == null
                }
                screenshot("complete-usage")
                if(input.optBoolean("verifyNarrow")) {step="narrow large-font release";checkNarrowLargeFont()}
            }
            step="home HTTP login";selectEndpoint("家中局域网",secret);lan=true
            checkPortraits("home-http-workers")
            step="cloudflare restore";selectEndpoint("Cloudflare") // deliberately no password
            checkPortraits("cloudflare-restored")
            step="home HTTP restore";selectEndpoint("家中局域网") // deliberately no password
            checkPortraits("home-http-restored")
            val icon=inst.targetContext.packageManager.getApplicationIcon(target)
            for(size in listOf(48,96)) {
                val b=Bitmap.createBitmap(size,size,Bitmap.Config.ARGB_8888);icon.setBounds(0,0,size,size);icon.draw(Canvas(b))
                evidence("launcher-$size.png").outputStream().use {b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()
            }
            evidence("result.json").writeText(JSONObject().put("version",pkg.versionName).put("debuggable",false)
                .put("cloudflare",true).put("homeHttp",true).put("passwordlessRoundTrip",true).put("realAvatars",true)
                .put("usageUi",input.optBoolean("verifyUsage")).put("modelMessagesSent",0).put("readMarksSent",0).toString())
            val result=JSONObject(evidence("result.json").readText()).put("narrowLargeFont",input.optBoolean("verifyNarrow"))
            evidence("result.json").writeText(result.toString())
        } catch(t:Throwable) {
            failure=AssertionError("Release UI failed at: $step",t)
            screenshot("failure")
        } finally {
            // These are the clean emulator's new sessions, never the user's physical phone.
            var cleanupFailed=false
            for(shortcut in listOfNotNull(if(lan)"家中局域网" else null,if(cf)"Cloudflare" else null)) try {
                if(find("连接工厂")==null){click("设置");click("连接与设备")}
                click(shortcut);click("连接工厂")
                waitUntil("Saved session not restored for cleanup"){find("设置")!=null && find("连接工厂")==null}
                click("设置");click("退出当前登录");click("退出")
                waitUntil("Own session not logged out"){find("连接工厂")!=null}
            } catch(t:Throwable) {
                cleanupFailed=true
                val error=AssertionError("Own QA session cleanup failed: $shortcut",t)
                if(failure==null)failure=error else failure!!.addSuppressed(error)
            }
            if(!cleanupFailed && failure==null) {
                val result=JSONObject(evidence("result.json").readText()).put("qaSessionsLoggedOut",true)
                evidence("result.json").writeText(result.toString())
            }
        }
        failure?.let {throw it}
    }
}
