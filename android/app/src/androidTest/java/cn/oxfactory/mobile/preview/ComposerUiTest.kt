package cn.oxfactory.mobile.preview

import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Bundle
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.FileInputStream
import kotlin.math.abs

/** Offline fixture only: never sends a message or alters a real account. */
@RunWith(AndroidJUnit4::class)
class ComposerUiTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private val worker="qa-composer-only"
    private val receipt="Steer accepted for active turn 01a199a4-e122-7ce0-8a26-9387373f890e"
    @Before fun isolated(){
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
        assertFalse((inst.targetContext.applicationContext as OxApplication).repository.state.value.authenticated)
    }
    private fun nodes():List<AccessibilityNodeInfo>{
        val result=mutableListOf<AccessibilityNodeInfo>()
        fun visit(n:AccessibilityNodeInfo?){if(n==null)return;result.add(n);for(i in 0 until n.childCount)visit(n.getChild(i))}
        val root=inst.uiAutomation.rootInActiveWindow;root?.refresh();visit(root);return result
    }
    private fun find(s:String)=nodes().firstOrNull {it.text?.toString()==s||it.contentDescription?.toString()==s}
    private fun waitFor(label:String,check:()->Boolean){val end=System.currentTimeMillis()+12000;while(System.currentTimeMillis()<end){if(check())return;Thread.sleep(100)};throw AssertionError(label)}
    private fun shell(s:String)=inst.uiAutomation.executeShellCommand(s).use {p->FileInputStream(p.fileDescriptor).use {String(it.readBytes()).trim()}}
    private fun click(label:String){waitFor("Missing $label"){find(label)!=null};var n=find(label);while(n!=null&&!n.isClickable&&!n.isSelected)n=n.parent;if(n?.isSelected!=true)assertTrue(n?.performAction(AccessibilityNodeInfo.ACTION_CLICK)==true);Thread.sleep(350)}
    private fun output(name:String)=File(inst.targetContext.filesDir,"qa-composer/$name").apply {parentFile!!.mkdirs()}
    private fun screenshot(name:String){inst.uiAutomation.takeScreenshot()?.let {b->output("$name.png").outputStream().use {b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()}}
    private fun fixture():HubUiState {
        val w=json("id" to worker,"name" to "输入栏走查员工","status" to "idle")
        val d=HubDevice("qa-composer-device","离线布局走查",false,"viewer",json("workers" to JSONArray(listOf(w))))
        return HubUiState(ready=true,hasCache=true,account="qa-composer-only",selected=d.id,devices=listOf(d),activeWorker=worker,
            messages=listOf(MessageEntry("job:receipt",receipt,1,state="completed",full=false)))
    }
    private fun show(block:()->Unit){
        val repo=(inst.targetContext.applicationContext as OxApplication).repository;val previous=repo.draft(worker)
        repo.saveDraft(worker,"")
        try{ActivityScenario.launch(AppActivity::class.java).use {scenario->
            scenario.onActivity {a->a.setContent {FactoryShell(repo,fixture())}}
            waitFor("Composer not visible"){find("更多发送选项")!=null&&nodes().any {it.isEditable}}
            block()
        }}finally{repo.saveDraft(worker,previous)}
    }
    private fun setText(text:String){
        val editor=nodes().first {it.isEditable}
        assertTrue(editor.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,Bundle().apply {putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,text)}))
        waitFor("Draft not updated"){nodes().firstOrNull {it.isEditable}?.text?.toString().orEmpty()==text}
        Thread.sleep(300)
    }
    private fun centered(name:String){
        inst.waitForIdleSync();Thread.sleep(400)
        val editor=Rect().also {nodes().first {it.isEditable}.getBoundsInScreen(it)}
        val accessibilityPlus=Rect().also {checkNotNull(find("更多发送选项")).getBoundsInScreen(it)}
        val accessibilitySend=Rect().also {checkNotNull(find("发送")).getBoundsInScreen(it)}
        val density=inst.targetContext.resources.displayMetrics.density
        // API-30's accessibility cache can retain the descendant icon's old
        // position after the parent row grows (the screenshot is correct).
        // Measure the actual painted ink, not that stale semantic rectangle.
        val bitmap=checkNotNull(inst.uiAutomation.takeScreenshot())
        fun ink(left:Int,right:Int):Rect {
            var minX=bitmap.width;var maxX=-1;var minY=bitmap.height;var maxY=-1
            for(y in editor.top until editor.bottom)for(x in left until right){val p=bitmap.getPixel(x,y)
                if(android.graphics.Color.red(p)<160 && android.graphics.Color.green(p)<160 && android.graphics.Color.blue(p)<160) {
                    minX=minOf(minX,x);maxX=maxOf(maxX,x);minY=minOf(minY,y);maxY=maxOf(maxY,y)
                }
            }
            check(maxX>=minX && maxY>=minY){"Icon pixels missing"};return Rect(minX,minY,maxX+1,maxY+1)
        }
        val plus=ink(0,(editor.left-2*density).toInt());val send=ink((editor.right+2*density).toInt(),bitmap.width)
        output("$name.png").outputStream().use {bitmap.compress(Bitmap.CompressFormat.PNG,100,it)};bitmap.recycle()
        output("$name.json").writeText(json("editor" to editor.flattenToString(),"paintedPlus" to plus.flattenToString(),"paintedSend" to send.flattenToString(),
            "accessibilityPlus" to accessibilityPlus.flattenToString(),"accessibilitySend" to accessibilitySend.flattenToString(),
            "plusDeltaPx" to (plus.exactCenterY()-editor.exactCenterY()),"sendDeltaPx" to (send.exactCenterY()-editor.exactCenterY()),"fontScale" to inst.targetContext.resources.configuration.fontScale).toString())
        assertTrue("Plus is not centered on the input: $plus / $editor",abs(plus.exactCenterY()-editor.exactCenterY())<=2*density)
        assertTrue("Send is not centered on the input: $send / $editor",abs(send.exactCenterY()-editor.exactCenterY())<=2*density)
        val screen=inst.targetContext.resources.displayMetrics
        for(r in listOf(editor,plus,send))assertTrue("Composer control clipped: $r",r.width()>0&&r.height()>0&&r.left>=0&&r.top>=0&&r.right<=screen.widthPixels&&r.bottom<=screen.heightPixels)
    }
    @Test fun oneLineAndExpandedInputKeepBothButtonsCentered()=show {
        setText("你好");centered("single-line")
        setText("第一行\n第二行\n第三行\n第四行");centered("multiple-lines")
    }
    @Test fun compactPanelHasNoAssignmentAndReceiptDoesNotSayCompleted()=show {
        waitFor("Receipt was not localized"){find("已送达")!=null}
        assertNull(find(receipt));assertNull(find("完成"));assertNull(find("读取完整结果"))
        click("更多发送选项")
        waitFor("Attachment options missing"){find("添加图片")!=null&&find("保持排队")!=null&&find("优先插话")!=null}
        assertNull(find("派活"));assertNull(find("项目 ID（可选）"));assertEquals(1,nodes().count {it.isEditable})
        assertFalse(nodes().any {it.className?.toString()=="android.widget.Switch"})
        click("优先插话");click("保持排队");screenshot("compact-panel-receipt")
        click("更多发送选项");waitFor("Panel did not close"){find("添加图片")==null}
        click("更多发送选项");waitFor("Panel did not reopen"){find("添加图片")!=null};assertNull(find("派活"))
    }
    @Test fun buttonsRemainCenteredAt320DpAndDoubleFont(){
        val font=shell("settings get system font_scale")
        val size=Regex("Override size: (\\d+x\\d+)").find(shell("wm size"))?.groupValues?.get(1)
        val width=inst.targetContext.resources.displayMetrics.widthPixels
        try{
            shell("wm size 880x1870");shell("settings put system font_scale 2.0")
            waitFor("Real 320 dp / double font missing"){val c=inst.targetContext.resources.configuration;c.screenWidthDp in 310..330&&c.fontScale>=1.99f}
            show {setText("你好");centered("narrow-single-line");setText("第一行\n第二行\n第三行");centered("narrow-multiple-lines")}
        }finally{
            shell(if(font.matches(Regex("[0-9]+(\\.[0-9]+)?")))"settings put system font_scale $font" else "settings delete system font_scale")
            shell(if(size==null)"wm size reset" else "wm size $size")
            waitFor("Original display did not restore"){val r=inst.targetContext.resources;r.displayMetrics.widthPixels==width&&abs(r.configuration.fontScale-(font.toFloatOrNull()?:1f))<.02f}
        }
    }
}
