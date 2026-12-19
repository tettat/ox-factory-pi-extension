package cn.oxfactory.mobile.preview

import android.app.UiAutomation
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Bundle
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.FileInputStream

/** Opt-in isolated Hub only. Exercises actual Activity/configuration changes,
 * rather than a desktop rendering or an overridden Compose density. */
@RunWith(AndroidJUnit4::class)
class FixtureLifecycleTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private fun nodes():List<AccessibilityNodeInfo> {
        val out=mutableListOf<AccessibilityNodeInfo>()
        fun visit(n:AccessibilityNodeInfo?){if(n==null)return;out.add(n);for(i in 0 until n.childCount)visit(n.getChild(i))}
        val root=inst.uiAutomation.rootInActiveWindow;root?.refresh();visit(root);return out
    }
    private fun find(text:String)=nodes().firstOrNull {it.text?.toString()==text||it.contentDescription?.toString()==text}
    private fun waitUntil(message:String,predicate:()->Boolean){val end=System.currentTimeMillis()+15000;while(System.currentTimeMillis()<end){if(predicate())return;Thread.sleep(150)};throw AssertionError(message)}
    private fun click(text:String){waitUntil("Missing $text"){find(text)!=null};var n=find(text);while(n!=null&&!n.isClickable)n=n.parent;assertTrue(n?.performAction(AccessibilityNodeInfo.ACTION_CLICK)==true);Thread.sleep(300)}
    private fun shell(command:String)=inst.uiAutomation.executeShellCommand(command).use {p->FileInputStream(p.fileDescriptor).use {String(it.readBytes()).trim()}}
    private fun screenshot(name:String){inst.uiAutomation.takeScreenshot()?.let {b->File(inst.targetContext.filesDir,"qa-ui/$name.png").apply {parentFile!!.mkdirs()}.outputStream().use {b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()}}
    private fun requireFixture():JSONObject {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish")){"Never alter physical device display settings"}
        val input=File(inst.targetContext.filesDir,"qa-lifecycle.json");check(input.exists())
        val config=JSONObject(input.readText());input.delete()
        val uri=java.net.URI(config.str("origin"))
        check(config.optBoolean("fixture")&&uri.scheme=="http"&&uri.host==HOME_LAN_HOST&&uri.port in 28790..28799&&config.str("worker")=="qa-image-network-only")
        return config
    }
    private fun onScreen(text:String) {
        val n=find(text)?:throw AssertionError("Missing $text");val rect=Rect();n.getBoundsInScreen(rect)
        val display=inst.targetContext.resources.displayMetrics
        assertTrue("$text is outside the viewport: $rect",rect.width()>0&&rect.height()>0&&rect.left>=0&&rect.top>=0&&rect.right<=display.widthPixels&&rect.bottom<=display.heightPixels)
    }
    @Test fun actualRotationLargeFontMenuAndDraftStayUsable()=runBlocking {
        val config=requireFixture();val context=inst.targetContext;val repo=(context.applicationContext as OxApplication).repository
        val font=shell("settings get system font_scale");val hardwareIme=shell("settings get secure show_ime_with_hard_keyboard")
        try {
            ActivityScenario.launch(AppActivity::class.java).use {scenario->
                repo.login(config.str("origin"),config.str("code")).join();config.remove("code")
                withTimeout(20000){repo.state.first {it.authenticated&&it.devices.any {d->d.id==config.str("device")&&d.online}}}
                repo.selectDevice(config.str("device"));val worker=config.str("worker")
                val key=conversationScope(repo.state.value.account,repo.state.value.selected,worker)
                LocalStore(context).merge(key,listOf(MessageEntry("qa-layout-reply","### 布局测试\n\n"+"这是用于长文本布局的测试内容。".repeat(80),System.currentTimeMillis(),state="completed")))
                repo.saveDraft(worker,"旋转后仍要保留的测试草稿");repo.openWorker(worker)
                waitUntil("Draft not restored"){find("旋转后仍要保留的测试草稿")!=null}
                click("更多");click("关注设置");onScreen("关闭员工菜单")
                inst.uiAutomation.setRotation(UiAutomation.ROTATION_FREEZE_90)
                waitUntil("Actual landscape configuration did not arrive"){context.resources.configuration.orientation==android.content.res.Configuration.ORIENTATION_LANDSCAPE}
                waitUntil("Conversation did not survive rotation"){find("更多")!=null}
                if(find("关闭员工菜单")!=null)click("关闭员工菜单")
                click("更多");click("关注设置");onScreen("关闭员工菜单");screenshot("landscape-attention")
                click("关闭员工菜单");click("更多");waitUntil("Menu would not reopen after landscape dismiss"){find("消息盒子")!=null}
                inst.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
                inst.uiAutomation.setRotation(UiAutomation.ROTATION_FREEZE_0)
                waitUntil("Portrait not restored"){context.resources.configuration.orientation==android.content.res.Configuration.ORIENTATION_PORTRAIT}
                shell("settings put system font_scale 1.45")
                waitUntil("Real large-font setting did not apply"){context.resources.configuration.fontScale>1.4f}
                waitUntil("Large-font conversation missing"){find("更多")!=null};click("更多");click("关注设置");onScreen("关闭员工菜单");screenshot("large-font-attention")
                click("关闭员工菜单")
                shell("settings put secure show_ime_with_hard_keyboard 1")
                val edit=nodes().first {it.isEditable};assertTrue(edit.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                assertTrue(edit.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,Bundle().apply {putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,"大字体长草稿测试。".repeat(18))}))
                var imeBottom=0
                waitUntil("Software keyboard did not actually appear") {
                    scenario.onActivity {a->val insets=androidx.core.view.ViewCompat.getRootWindowInsets(a.window.decorView)
                        imeBottom=if(insets?.isVisible(androidx.core.view.WindowInsetsCompat.Type.ime())==true)insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.ime()).bottom else 0}
                    imeBottom>0
                }
                Thread.sleep(500);onScreen("更多发送选项");onScreen("发送")
                val sendBounds=Rect();find("发送")!!.getBoundsInScreen(sendBounds)
                assertTrue("Send button covered by the software keyboard",sendBounds.bottom<=context.resources.displayMetrics.heightPixels-imeBottom+1)
                screenshot("large-font-keyboard")
                inst.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK);Thread.sleep(300)
                scenario.recreate()
                waitUntil("Draft lost on recreation"){nodes().any {it.isEditable&&it.text?.toString()?.startsWith("大字体长草稿测试。") == true}}
                click("更多");click("关注设置");click("关闭员工菜单");click("更多");waitUntil("Recreated menu stuck"){find("消息盒子")!=null}
                File(context.filesDir,"qa-lifecycle-summary.json").writeText(json("fixture" to true,"actualRotation" to true,"actualFontScale" to context.resources.configuration.fontScale,
                    "draftSurvivedRecreation" to true,"nestedMenuReopened" to true,"softwareKeyboardVisible" to true,"modelCalls" to 0).toString())
            }
        } finally {
            if(font.matches(Regex("[0-9]+(\\.[0-9]+)?")))shell("settings put system font_scale $font") else shell("settings delete system font_scale")
            if(hardwareIme in listOf("0","1"))shell("settings put secure show_ime_with_hard_keyboard $hardwareIme") else shell("settings delete secure show_ime_with_hard_keyboard")
            inst.uiAutomation.setRotation(UiAutomation.ROTATION_UNFREEZE)
            config.remove("code");repo.logout().join();assertFalse("Own fixture session not logged out",repo.state.value.authenticated)
        }
    }
}
