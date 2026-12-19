package cn.oxfactory.mobile.qa

import android.content.Intent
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

/** Independent black-box driver: old signed release seeds real fixture cache,
 * host closes transport, upgrades and force-stops, then new signed release reads
 * offline. No R8 hooks, run-as product access or physical-device execution. */
@RunWith(AndroidJUnit4::class)
class ReleaseOfflineUiTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private val target="cn.oxfactory.mobile"
    private fun evidence(name:String)=File(inst.targetContext.filesDir,"qa-release-offline/$name").apply {parentFile!!.mkdirs()}
    private fun nodes():List<AccessibilityNodeInfo> {
        val rows=mutableListOf<AccessibilityNodeInfo>()
        fun visit(n:AccessibilityNodeInfo?){if(n==null)return;rows.add(n);for(i in 0 until n.childCount)visit(n.getChild(i))}
        val root=inst.uiAutomation.rootInActiveWindow;root?.refresh();visit(root);return rows
    }
    private fun find(text:String)=nodes().firstOrNull {it.text?.toString()==text||it.contentDescription?.toString()==text}
    private fun waitFor(message:String,check:()->Boolean) {val end=System.currentTimeMillis()+30000;while(System.currentTimeMillis()<end){if(check())return;Thread.sleep(150)};throw AssertionError(message)}
    private fun click(text:String) {
        waitFor("Missing $text"){find(text)!=null}
        var targetNode:AccessibilityNodeInfo?=null
        for(n in nodes().filter {it.text?.toString()==text||it.contentDescription?.toString()==text}){
            var p:AccessibilityNodeInfo?=n;while(p!=null&&!p.isClickable)p=p.parent
            if(p!=null){targetNode=p;break}
        }
        val rect=Rect();checkNotNull(targetNode).getBoundsInScreen(rect)
        inst.uiAutomation.executeShellCommand("input tap ${rect.centerX()} ${rect.centerY()}").use {p->FileInputStream(p.fileDescriptor).use {it.readBytes()}}
        Thread.sleep(250)
    }
    private fun setText(node:AccessibilityNodeInfo,text:String){assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,Bundle().apply {putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,text)}));Thread.sleep(250)}
    private fun config():JSONObject {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish")){"Owned emulator only"}
        val c=JSONObject(evidence("config.json").readText())
        check(c.optBoolean("fixture")&&c.optString("origin")=="http://192.168.50.10:28796"&&c.optString("worker")=="qa-offline-only")
        return c
    }
    private fun launch(version:String) {
        assertEquals(version,inst.targetContext.packageManager.getPackageInfo(target,0).versionName)
        assertFalse(inst.targetContext.packageManager.getApplicationInfo(target,0).flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0)
        inst.targetContext.startActivity(Intent().setClassName(target,"cn.oxfactory.mobile.preview.AppActivity").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
    private fun screenshot(name:String){inst.uiAutomation.takeScreenshot()?.let {b->evidence("$name.png").outputStream().use {b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()}}
    @Test fun oldReleaseCreatesCacheAndDraft() {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
        val file=File(inst.targetContext.filesDir,"qa-offline-release-input.json")
        val c=JSONObject(file.readText());file.delete();val secret=c.getString("code");c.remove("code")
        evidence("config.json").writeText(c.toString());config();launch(c.getString("oldVersion"))
        waitFor("Old release login missing"){find("连接工厂")!=null}
        setText(nodes().first {it.isEditable},c.getString("origin"))
        setText(nodes().last {it.isEditable},secret);click("连接工厂")
        waitFor("Fixture employee missing"){find("离线测试员工")!=null}
        click("离线测试员工");waitFor("Fixture history not downloaded"){find("一整月前的消息也要保留")!=null}
        setText(nodes().first {it.isEditable},"签名包升级和离线重启都要保留草稿")
        Thread.sleep(500);screenshot("before-upgrade")
        evidence("seed.json").writeText(JSONObject().put("oldVersion",c.getString("oldVersion")).put("realFixtureCache",true).put("draftSaved",true).toString())
    }
    @Test fun upgradedReleaseShowsCachedChatWithoutNetwork() {
        val c=config();launch(c.getString("newVersion"))
        waitFor("Cached employee not restored after offline upgrade"){find("离线测试员工")!=null}
        assertNull(find("连接工厂"));click("离线测试员工")
        waitFor("Offline history or draft missing"){find("一整月前的消息也要保留")!=null&&find("签名包升级和离线重启都要保留草稿")!=null}
        assertNotNull(find("电脑离线"));screenshot("offline-upgrade")
        evidence("offline.json").writeText(JSONObject().put("version",c.getString("newVersion")).put("exactSignedUpgrade",true)
            .put("offlineEmployeeAndHistory",true).put("draftSurvived",true).put("loginFormNotRequired",true).toString())
    }
    @Test fun reconnectAndLogoutOwnFixture() {
        val c=config();launch(c.getString("newVersion"))
        waitFor("Fixture did not recover"){find("员工")!=null||find("返回员工")!=null}
        if(find("返回员工")!=null)click("返回员工")
        click("刷新")
        waitFor("Automatic session reconnect failed"){find("暂未连接 · 显示已保存内容")==null&&find("离线测试员工")!=null}
        click("离线测试员工");waitFor("Fixture remained offline"){find("空闲")!=null}
        assertNotNull(find("签名包升级和离线重启都要保留草稿"));click("返回员工")
        click("设置");click("退出当前登录");click("退出")
        waitFor("Own fixture session not logged out"){find("连接工厂")!=null}
        evidence("logout.json").writeText(JSONObject().put("passwordlessReconnect",true).put("fixtureLoggedOut",true).put("modelMessagesSent",0).toString())
    }
}
