package cn.oxfactory.mobile.qa

import android.app.UiAutomation
import android.graphics.Rect
import android.os.Bundle
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.io.FileInputStream
import org.json.JSONObject
import org.junit.Test
import org.junit.runner.RunWith

/** Configure a blank emulator through the normal release UI, then leave automation
 * before the real Shizuku agent runs. There is no production configuration path. */
@RunWith(AndroidJUnit4::class)
class WorkspaceTextSetupTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private val automation get()=inst.getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES)
    private fun nodes():List<AccessibilityNodeInfo>{
        val result=mutableListOf<AccessibilityNodeInfo>()
        fun walk(node:AccessibilityNodeInfo?,depth:Int){
            if(node==null || depth>20 || result.size>=500)return
            result.add(node)
            for(i in 0 until node.childCount)walk(node.getChild(i),depth+1)
        }
        walk(automation.rootInActiveWindow,0)
        return result
    }
    private fun label(node:AccessibilityNodeInfo,text:String)=
        node.text?.toString()==text||node.contentDescription?.toString()==text
    private fun find(text:String)=nodes().firstOrNull {label(it,text)}
    private fun await(stage:String,test:()->Boolean){
        val end=System.currentTimeMillis()+28000
        while(System.currentTimeMillis()<end){if(test())return;Thread.sleep(350)}
        error("Missing QA stage: $stage")
    }
    private fun command(cmd:String){
        automation.executeShellCommand(cmd).use{p->FileInputStream(p.fileDescriptor).use{it.readBytes()}}
    }
    private fun tap(node:AccessibilityNodeInfo){
        val b=Rect().also(node::getBoundsInScreen)
        check(!b.isEmpty)
        command("input -d 0 tap "+b.centerX()+" "+b.centerY())
        Thread.sleep(380)
    }
    private fun click(text:String){
        var target:AccessibilityNodeInfo?=null
        await(text){
            target=nodes().filter{label(it,text)}.mapNotNull{match->
                var n:AccessibilityNodeInfo?=match
                while(n!=null&&!n.isClickable)n=n.parent
                n
            }.firstOrNull()
            target!=null
        }
        tap(checkNotNull(target))
    }
    private fun chooseWithScroll(text:String){
        repeat(12){
            if(find(text)!=null){click(text);return}
            val scroller=nodes().firstOrNull{n->n.isScrollable&&n.getActionList().contains(
                AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_FORWARD)}
            if(scroller?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)!=true){
                val root=checkNotNull(automation.rootInActiveWindow)
                val b=Rect().also(root::getBoundsInScreen)
                command("input -d 0 swipe "+b.centerX()+" "+(b.top+b.height()*7/10)+" "+b.centerX()+" "+(b.top+b.height()*3/10)+" 350")
            }
            Thread.sleep(450)
        }
        error("QA option not visible: $text")
    }
    @Test fun pairAndAuthorizeSyntheticWorkScreen() {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
        val f=File(inst.targetContext.filesDir,"workspace-text-fixture.json")
        val fixture=try{JSONObject(f.readText())}finally{f.delete()}
        check(fixture.optString("endpoint")=="http://192.168.50.10:18892")
        val code=fixture.getString("code")
        await("clean login"){find("连接工厂")!=null}
        val edits=nodes().filter{it.className?.toString()=="android.widget.EditText"&&it.isEditable}
        check(edits.size==2){"Expected separate address and code editors"}
        fun set(node:AccessibilityNodeInfo,value:String){
            check(node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,Bundle().apply{putCharSequence(ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,value)}))
        }
        set(edits[0],fixture.getString("endpoint"))
        set(nodes().filter{it.className?.toString()=="android.widget.EditText"&&it.isEditable}[1],code)
        click("连接工厂")
        await("paired"){find("设置")!=null&&find("连接工厂")==null}
        click("设置");chooseWithScroll("手机控制")
        var toggle:AccessibilityNodeInfo?=null
        await("control switch"){
            toggle=nodes().firstOrNull{it.isCheckable&&it.isVisibleToUser}
            toggle!=null
        }
        if(!checkNotNull(toggle).isChecked)tap(checkNotNull(toggle))
        await("system notification permission or connection"){
            val allow=nodes().firstOrNull{it.packageName?.toString()?.endsWith(".permissioncontroller")==true&&label(it,"Allow")}
            if(allow!=null)tap(allow)
            find("授权连接")!=null||find("工作屏")!=null
        }
        if(find("授权连接")!=null){
            click("授权连接")
            var allow:AccessibilityNodeInfo?=null
            await("Shizuku grant"){
                allow=nodes().firstOrNull{it.packageName?.toString()=="moe.shizuku.privileged.api"&&
                    (label(it,"Allow all the time")||label(it,"Allow"))}
                allow!=null
            }
            tap(checkNotNull(allow))
        }
        await("workspace ready"){find("工作屏")!=null}
        chooseWithScroll("允许的应用")
        chooseWithScroll("合成工作屏");click("完成")
        chooseWithScroll("独立控制验收电脑")
        await("fixture tool online"){find("已就绪 · 工厂已连接")!=null}
    }
}
