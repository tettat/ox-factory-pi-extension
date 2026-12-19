package cn.oxfactory.mobile.qa

import android.content.pm.ApplicationInfo
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.FileInputStream

/** Explicit physical opt-in. Ordinary UI only; no access to product private files. */
@RunWith(AndroidJUnit4::class)
class PhysicalReleaseUiTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private val pkg="cn.oxfactory.mobile"
    private fun nodes():List<AccessibilityNodeInfo> {
        val all=mutableListOf<AccessibilityNodeInfo>()
        fun visit(n:AccessibilityNodeInfo?){if(n==null)return;all+=n;for(i in 0 until n.childCount)visit(n.getChild(i))}
        val root=inst.uiAutomation.rootInActiveWindow;root?.refresh();visit(root);return all
    }
    private fun find(s:String)=nodes().firstOrNull{it.text?.toString()==s||it.contentDescription?.toString()==s}
    private fun bounds(n:AccessibilityNodeInfo)=Rect().also{n.getBoundsInScreen(it)}
    private fun waitFor(label:String,check:()->Boolean){val until=System.currentTimeMillis()+35000;while(System.currentTimeMillis()<until){if(check())return;Thread.sleep(200)};throw AssertionError(label)}
    private fun shell(command:String)=inst.uiAutomation.executeShellCommand(command).use{p->FileInputStream(p.fileDescriptor).use{String(it.readBytes()).trim()}}
    private fun click(label:String){
        waitFor("Missing control: $label"){find(label)!=null}
        var target:AccessibilityNodeInfo?=null
        for(candidate in nodes().filter{it.text?.toString()==label||it.contentDescription?.toString()==label}){
            var n:AccessibilityNodeInfo?=candidate;while(n!=null&&!n.isClickable&&!n.isSelected)n=n.parent
            if(n?.isSelected==true)return
            if(n?.isClickable==true&&n.isEnabled){target=n;break}
        }
        val r=bounds(checkNotNull(target){"No enabled action: $label"})
        val result=shell("input tap ${r.centerX()} ${r.centerY()}")
        check(!result.contains("SecurityException")&&!result.contains("INJECT_EVENTS")){"Physical input denied; do not bypass device security"}
        Thread.sleep(350)
    }
    private fun setText(n:AccessibilityNodeInfo,value:String){
        check(n.packageName?.toString()==pkg&&n.isEditable)
        assertTrue("Text entry denied",n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,Bundle().apply{putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,value)}));Thread.sleep(250)
    }
    private fun back(){val r=shell("input keyevent KEYCODE_BACK");check(!r.contains("SecurityException"));Thread.sleep(350)}
    private fun file(name:String)=File(inst.targetContext.filesDir,"qa-physical-release/$name").apply{parentFile!!.mkdirs()}
    private fun capture(name:String){inst.uiAutomation.takeScreenshot()?.let{b->file("$name.png").outputStream().use{b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()}}
    private fun chat(){click("员工");click("真机走查员工");waitFor("Fixture chat not visible"){find("返回员工")!=null&&nodes().any{it.isEditable}}}
    private fun logout(){
        if(find("关闭员工菜单")!=null)click("关闭员工菜单")
        if(find("返回员工")!=null)click("返回员工")
        click("设置");click("退出当前登录");click("退出");waitFor("Own logout incomplete"){find("连接工厂")!=null}
    }
    private fun swipe(older:Boolean){
        val screen=bounds(checkNotNull(inst.uiAutomation.rootInActiveWindow))
        val x=screen.centerX();val top=(screen.height()*.28).toInt();val bottom=(screen.height()*.75).toInt()
        val y1=if(older)top else bottom;val y2=if(older)bottom else top
        val result=shell("input swipe $x $y1 $x $y2 350")
        check(!result.contains("SecurityException")&&!result.contains("INJECT_EVENTS")){"Scroll denied; do not bypass device security"};Thread.sleep(300)
    }
    @Test fun originalSignedPhysicalScrollComposerMenuAndExplicitRelaunch(){
        check(InstrumentationRegistry.getArguments().getString("physicalOptIn")=="22011211C-code16")
        check(Build.MODEL=="22011211C"&&Build.VERSION.SDK_INT==31&&Build.HARDWARE !in listOf("ranchu","goldfish"))
        val input=File(inst.targetContext.filesDir,"qa-physical-input.json")
        val c=JSONObject(input.readText());check(input.delete())
        check(c.optBoolean("fixture")&&c.getString("origin")=="http://192.168.50.10:28809"&&c.getString("worker")=="qa-physical-only")
        val restoreOrigin="https://hub.example.com"
        check(c.getString("restoreOrigin")==restoreOrigin)
        assertEquals("0.1.15-beta",inst.targetContext.packageManager.getPackageInfo(pkg,0).versionName)
        assertEquals(0,inst.targetContext.packageManager.getApplicationInfo(pkg,0).flags and ApplicationInfo.FLAG_DEBUGGABLE)
        waitFor("Original login screen required"){find("连接工厂")!=null}
        val before=nodes().filter{it.isEditable};check(before.size==2&&before.first().text?.toString()==restoreOrigin&&before.last().text.isNullOrEmpty())
        check(find("返回已保存内容")==null){"Existing visible account/cache; do not replace it"}
        val result=JSONObject().put("physicalModel",Build.MODEL).put("sdk",Build.VERSION.SDK_INT).put("originalSignedVersion","0.1.15-beta")
            .put("initialProductionLoginPage",true).put("productPrivateFilesAccessed",false).put("globalSettingsChanged",false).put("realMessageSent",false)
        var fixtureConnected=false;var syntheticVisible=false;var restoreNeeded=false
        fun save(){file("result.json").writeText(result.toString())}
        try{
            setText(before.first(),c.getString("origin"));setText(nodes().last{it.isEditable},c.getString("code"));c.remove("code")
            click("连接工厂");waitFor("Fixture login incomplete"){find("员工")!=null&&find("连接工厂")==null};fixtureConnected=true;restoreNeeded=true
            chat();syntheticVisible=true
            waitFor("Latest fixture message missing"){nodes().any{it.text?.toString()?.contains("真机布局走查末尾")==true}}
            assertNull(find("排队中"));capture("physical-latest")
            val checks=JSONArray()
            repeat(3){cycle->
                repeat(15){swipe(true)}
                waitFor("Oldest live text not visible"){nodes().any{it.text?.toString()?.startsWith("我在继续推进")==true}}
                val body=nodes().first{it.text?.toString()?.startsWith("我在继续推进")==true};val r=bounds(body);val screen=bounds(checkNotNull(inst.uiAutomation.rootInActiveWindow))
                assertTrue("Body width collapsed",r.width()>screen.width()*.65)
                assertTrue("Short prose became a vertical column",r.height() in 30..(screen.height()*.35).toInt())
                assertTrue(body.text.toString().contains("完整可读"))
                checks.put(JSONObject().put("cycle",cycle+1).put("bodyWidth",r.width()).put("bodyHeight",r.height()).put("screenWidth",screen.width()))
                capture("physical-oldest-${cycle+1}")
                repeat(15){swipe(false)}
                waitFor("Latest message lost after recycling"){nodes().any{it.text?.toString()?.contains("真机布局走查末尾")==true}}
            }
            result.put("scrollRecycling",checks);save()
            val draft="physical QA draft only"
            setText(nodes().first{it.isEditable},draft)
            val field=bounds(nodes().first{it.isEditable});val add=bounds(checkNotNull(find("更多发送选项")));val send=bounds(checkNotNull(find("发送")))
            assertTrue("Add not vertically centered",kotlin.math.abs(field.centerY()-add.centerY())<=4)
            assertTrue("Send not vertically centered",kotlin.math.abs(field.centerY()-send.centerY())<=4)
            result.put("composerCenterDeltaPx",JSONObject().put("add",kotlin.math.abs(field.centerY()-add.centerY())).put("send",kotlin.math.abs(field.centerY()-send.centerY())))
            capture("physical-composer")
            click("更多发送选项");waitFor("Options absent"){find("添加图片")!=null};assertNull(find("派活"));capture("physical-options");click("更多发送选项")
            click("更多");click("关注设置");click("关闭员工菜单");click("更多");waitFor("Nested dismissal locked menu"){find("消息盒子")!=null};capture("physical-menu-reopened");back()
            result.put("noAssignmentOption",true).put("nestedMenuReopens",true);save()
            val oldPid=shell("pidof $pkg");check(oldPid.isNotBlank())
            check(!shell("dumpsys activity services $pkg").contains("DeliveryService"))
            shell("am force-stop $pkg");waitFor("Own app not stopped"){shell("pidof $pkg").isBlank()}
            check(shell("am start -W -n $pkg/cn.oxfactory.mobile.preview.AppActivity").contains("Status: ok"))
            waitFor("Session not restored"){find("员工")!=null&&find("连接工厂")==null}
            val newPid=shell("pidof $pkg");check(newPid.isNotBlank()&&newPid!=oldPid)
            chat();waitFor("Draft not restored"){nodes().any{it.isEditable&&it.text?.toString()==draft}}
            capture("physical-reopened-draft");setText(nodes().first{it.isEditable},"")
            result.put("explicitRelaunchNewPid",true).put("draftRestored",true).put("sessionRestoredWithoutPairing",true).put("fixtureAssertionsPassed",true);save()
        }catch(t:Throwable){
            result.put("failureType",t.javaClass.simpleName).put("failureMessage",t.message?.take(150));save()
            if(syntheticVisible)capture("physical-failure")
            throw t
        }finally{
            if(fixtureConnected){
                if(nodes().any{it.isEditable}&&find("返回员工")!=null)setText(nodes().first{it.isEditable},"")
                logout();fixtureConnected=false;syntheticVisible=false;result.put("ownFixtureLoggedOut",true);save()
            }
            if(restoreNeeded){
                // Normal UI authentication is necessary to restore the persisted
                // origin; no private preferences/database edits or session cloning.
                setText(nodes().first{it.isEditable},restoreOrigin)
                setText(nodes().last{it.isEditable},c.getString("restoreCode"));c.remove("restoreCode")
                click("连接工厂");waitFor("Original origin not restored"){find("员工")!=null&&find("连接工厂")==null}
                result.put("productionOriginRestoredNormally",true)
                if(!c.optBoolean("keepProductionLoggedIn")){logout();result.put("originalLoggedOutStateRestored",true)}
                else result.put("productionLeftLoggedIn",true)
                // Never capture real employees, credentials, notifications or a
                // production page; only the sanitized result is exported.
                save()
            }else{
                if(find("连接工厂")!=null){setText(nodes().first{it.isEditable},restoreOrigin);setText(nodes().last{it.isEditable},"")}
                result.put("noAuthenticatedStateChanged",true);save()
            }
            c.remove("restoreCode");c.remove("code")
        }
    }
}
