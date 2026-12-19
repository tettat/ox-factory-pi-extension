package cn.oxfactory.mobile.qa

import android.content.pm.ApplicationInfo
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Bundle
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.FileInputStream

/** Independent driver; no product instrumentation, R8 hooks or real factory account. */
@RunWith(AndroidJUnit4::class)
class ReleaseMarkdownUiTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private fun nodes():List<AccessibilityNodeInfo> {
        val all=mutableListOf<AccessibilityNodeInfo>()
        fun walk(n:AccessibilityNodeInfo?){if(n==null)return;all.add(n);for(i in 0 until n.childCount)walk(n.getChild(i))}
        val root=inst.uiAutomation.rootInActiveWindow;root?.refresh();walk(root);return all
    }
    private fun find(s:String)=nodes().firstOrNull{it.text?.toString()==s||it.contentDescription?.toString()==s}
    private fun waitFor(label:String,test:()->Boolean){val end=System.currentTimeMillis()+30000;while(System.currentTimeMillis()<end){if(test())return;Thread.sleep(150)};throw AssertionError(label)}
    private fun shell(command:String)=inst.uiAutomation.executeShellCommand(command).use{p->FileInputStream(p.fileDescriptor).use{String(it.readBytes())}}
    private fun click(label:String){
        waitFor("Missing $label"){find(label)!=null}
        val candidates=nodes().filter{it.text?.toString()==label||it.contentDescription?.toString()==label}
        var chosen:AccessibilityNodeInfo?=null
        for(n in candidates){
            var p:AccessibilityNodeInfo?=n
            while(p!=null&&!p.isClickable&&!p.isSelected)p=p.parent
            if(p?.isSelected==true)return // selected Compose navigation has no click action
            if(p!=null){chosen=p;break}
        }
        val rect=Rect();checkNotNull(chosen).getBoundsInScreen(rect);shell("input tap ${rect.centerX()} ${rect.centerY()}");Thread.sleep(300)
    }
    private fun setText(n:AccessibilityNodeInfo,text:String){assertTrue(n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,Bundle().apply{putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,text)}))}
    private fun file(name:String)=File(inst.targetContext.filesDir,"qa-markdown-release/$name").apply{parentFile!!.mkdirs()}
    private fun capture(name:String) { inst.uiAutomation.takeScreenshot()?.let {b->file(name).outputStream().use{b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()} }

    @Test fun signedReleaseReadsOnlySyntheticMathAndLogsOut() {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish")){"Owned emulator only"}
        val input=File(inst.targetContext.filesDir,"qa-markdown-input.json")
        val c=JSONObject(input.readText());input.delete()
        check(c.optBoolean("fixture")&&c.getString("origin")=="http://192.168.50.10:28799"&&c.getString("worker")=="qa-math-only")
        val target="cn.oxfactory.mobile"
        assertEquals(c.getString("version"),inst.targetContext.packageManager.getPackageInfo(target,0).versionName)
        assertEquals(0,inst.targetContext.packageManager.getApplicationInfo(target,0).flags and ApplicationInfo.FLAG_DEBUGGABLE)
        assertTrue(shell("am start -W -n $target/cn.oxfactory.mobile.preview.AppActivity").contains("Status: ok"))
        waitFor("Signed login missing"){find("连接工厂")!=null}
        setText(nodes().first{it.isEditable},c.getString("origin"));setText(nodes().last{it.isEditable},c.getString("code"))
        var loggedIn=false;var signedText="";var fontRecovery:JSONObject?=null
        try {
            click("连接工厂")
            waitFor("Fixture login incomplete"){find("连接工厂")==null&&find("员工")!=null};loggedIn=true
            // A preceding connection test can legitimately leave the app on Settings.
            click("员工");waitFor("Fixture employee missing"){find("公式走查员工")!=null}
            click("公式走查员工")
            waitFor("Synthetic formula content missing") {
                val n=nodes().firstOrNull{it.text?.toString()?.startsWith("原生公式验收\n")==true}
                signedText=n?.text?.toString().orEmpty()
                signedText.contains("下一行保留")&&signedText.contains("\\begin{pmatrix}")&&!signedText.contains("\\[")
            }
            assertTrue(signedText.contains("\$price\$"));assertTrue(signedText.contains("\$12.50\$"))
            Thread.sleep(1200)
            inst.uiAutomation.takeScreenshot()?.let{b->file("signed-math.png").outputStream().use{b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()}
            if(c.optBoolean("fontChecks")) {
                click("返回员工");click("设置");click("聊天字体")
                click("楷体")
                waitFor("Font preview absent") {nodes().any{it.text?.toString()?.contains("Stay curious. 0123456789")==true}}
                Thread.sleep(650);capture("signed-kai-preview.png")
                click("返回设置");waitFor("Setting was not saved") {find("楷体")!=null}
                val oldPid=shell("pidof $target").trim();check(oldPid.isNotBlank())
                shell("am force-stop $target");waitFor("App process did not stop"){shell("pidof $target").trim().isBlank()}
                assertTrue(shell("am start -W -n $target/cn.oxfactory.mobile.preview.AppActivity").contains("Status: ok"))
                waitFor("Original session not recovered"){find("员工")!=null&&find("连接工厂")==null}
                val newPid=shell("pidof $target").trim();assertTrue(newPid.isNotBlank()&&newPid!=oldPid)
                click("设置");waitFor("Font preference did not survive process death"){find("楷体")!=null};capture("signed-font-restored.png")
                click("聊天字体");click("宋体");Thread.sleep(650);capture("signed-serif-preview.png")
                click("返回设置");click("员工");click("公式走查员工")
                waitFor("Serif conversation not rendered"){nodes().any{it.text?.toString()?.startsWith("原生公式验收\n")==true}}
                Thread.sleep(1000);capture("signed-serif-body.png")
                click("返回员工");click("设置");click("聊天字体");click("系统默认");click("返回设置")
                fontRecovery=JSONObject().put("oldPid",oldPid).put("newPid",newPid).put("explicitRelaunch",true)
                    .put("sameSessionRecoveredWithoutPairing",true).put("fontPersisted",true).put("resetToSystem",true)
            }
        } finally {
            if(loggedIn){if(find("返回员工")!=null)click("返回员工");click("设置");click("退出当前登录");click("退出");waitFor("Fixture logout failed"){find("连接工厂")!=null}}
        }
        file("result.json").writeText(JSONObject().put("version",c.getString("version")).put("nonDebuggable",true)
            .put("syntheticContentOnly",true).put("literalCodeAndCurrencyPreserved",true).put("ownFixtureLoggedOut",true)
            .put("visualReviewRequired",true).put("fontRecovery",fontRecovery).put("renderedAccessibilityText",signedText).toString())
    }
}
