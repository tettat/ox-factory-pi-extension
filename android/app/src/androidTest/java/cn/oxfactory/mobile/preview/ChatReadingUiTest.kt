package cn.oxfactory.mobile.preview

import android.graphics.Bitmap
import android.graphics.Rect
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.TextView
import androidx.activity.compose.setContent
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateOf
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

/** Synthetic offline conversation; never opens an employee or sends a message. */
@RunWith(AndroidJUnit4::class)
class ChatReadingUiTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private val body="## 阅读定位测试\n\n"+(1..90).joinToString("\n\n") {"段落 $it：正在阅读这一段时，新回复和实时追加都不能把画面拉回底部。这里是保留原始阅读位置的测试正文。"}
    @Before fun isolated() {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish")) {"Disposable emulator only"}
        assertFalse((inst.targetContext.applicationContext as OxApplication).repository.state.value.authenticated)
    }
    private fun fixture():HubUiState {
        val worker=json("id" to "qa-reading","name" to "阅读走查员工 · 很长的名称","status" to "running")
        val device=HubDevice("qa-reading-device","阅读走查",false,"viewer",json("workers" to JSONArray(listOf(worker))))
        return HubUiState(ready=true,hasCache=true,account="qa-reading-only",selected=device.id,devices=listOf(device),activeWorker="qa-reading",
            messages=listOf(MessageEntry("job:reading",body,10,state="running")))
    }
    private fun nodes():List<AccessibilityNodeInfo> {
        val all=mutableListOf<AccessibilityNodeInfo>()
        fun visit(n:AccessibilityNodeInfo?){if(n==null)return;all.add(n);for(i in 0 until n.childCount)visit(n.getChild(i))}
        val root=inst.uiAutomation.rootInActiveWindow;root?.refresh();visit(root);return all
    }
    private fun find(value:String)=nodes().firstOrNull {it.text?.toString()==value||it.contentDescription?.toString()==value}
    private fun waitFor(message:String,condition:()->Boolean){val end=System.currentTimeMillis()+12000;while(System.currentTimeMillis()<end){if(condition())return;Thread.sleep(100)};throw AssertionError(message)}
    private fun click(value:String){waitFor("Missing $value"){find(value)!=null};var n=find(value);while(n!=null&&!n.isClickable)n=n.parent;assertTrue(n?.performAction(AccessibilityNodeInfo.ACTION_CLICK)==true);Thread.sleep(350)}
    private fun screenshot(name:String){inst.uiAutomation.takeScreenshot()?.let {b->File(inst.targetContext.filesDir,"qa-reading/$name.png").apply {parentFile!!.mkdirs()}.outputStream().use {b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()}}
    private fun shell(command:String)=inst.uiAutomation.executeShellCommand(command).use {p->FileInputStream(p.fileDescriptor).use {String(it.readBytes()).trim()}}
    private fun textView(root:View):TextView? {
        if(root is TextView&&root.text.toString().startsWith("阅读定位测试"))return root
        if(root is ViewGroup)for(i in 0 until root.childCount)textView(root.getChildAt(i))?.let {return it}
        return null
    }
    private data class Anchor(val character:Int,val y:Int)
    private fun anchor(scenario:ActivityScenario<AppActivity>,character:Int?=null):Anchor {
        var result:Anchor?=null
        scenario.onActivity {a->
            val view=checkNotNull(textView(a.window.decorView));val layout=checkNotNull(view.layout)
            val xy=IntArray(2);view.getLocationOnScreen(xy)
            val clip=Rect();check(view.getGlobalVisibleRect(clip)) {"Reading content disappeared"}
            // AndroidView's global clip can include the Compose header overlay.
            // Sample inside the visible conversation, not a line behind it.
            val sampleY=maxOf(clip.top+80*view.resources.displayMetrics.density,view.resources.displayMetrics.heightPixels/3f).coerceAtMost(clip.bottom-1f)
            val line=if(character==null)layout.getLineForVertical((sampleY-xy[1]).toInt().coerceAtLeast(0)) else layout.getLineForOffset(character.coerceAtMost(view.text.length))
            result=Anchor(character?:layout.getLineStart(line),xy[1]+layout.getLineTop(line))
        }
        return checkNotNull(result)
    }
    private fun show(block:(ActivityScenario<AppActivity>,MutableState<HubUiState>)->Unit) {
        val state=mutableStateOf(fixture())
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            scenario.onActivity {a->a.setContent {FactoryShell((a.application as OxApplication).repository,state.value)}}
            waitFor("Long answer not shown"){find("展开全文")!=null};click("展开全文")
            waitFor("Full answer not rendered"){var ready=false;scenario.onActivity {a->ready=textView(a.window.decorView)?.text?.contains("段落 90：")==true};ready}
            Thread.sleep(350);block(scenario,state)
        }
    }
    private fun readOlder(scenario:ActivityScenario<AppActivity>):Anchor {
        val bottom=anchor(scenario)
        repeat(2){
            val list=nodes().firstOrNull {it.isScrollable&&it.actionList.any {a->a.id==AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD}}
            assertNotNull("Chat must expose older-message scrolling",list)
            assertTrue(list!!.performAction(AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD));Thread.sleep(650)
        }
        val older=anchor(scenario)
        assertTrue("The actual viewport must move up within one long message",older.character<bottom.character-100)
        return older
    }
    private fun unchanged(name:String,before:Anchor,after:Anchor) {
        File(inst.targetContext.filesDir,"qa-reading/$name.json").apply {parentFile!!.mkdirs()}.writeText(json("character" to before.character,"beforeY" to before.y,"afterY" to after.y,"deltaPx" to (after.y-before.y)).toString())
        assertTrue("Reading line jumped: ${before.y} -> ${after.y}",kotlin.math.abs(before.y-after.y)<=4*inst.targetContext.resources.displayMetrics.density)
    }
    @Test fun oneLongMessageStillOffersReturnToLatest()=show {scenario,_->
        readOlder(scenario);screenshot("one-long-message-before-assert")
        assertNotNull("A single tall message needs the latest shortcut too",find("最新消息"))
        click("最新消息");waitFor("Latest shortcut did not settle"){find("最新消息")==null}
    }
    @Test fun separateReplyDoesNotPullTheReaderToTheBottom()=show {scenario,state->
        val before=readOlder(scenario);screenshot("before-new-reply")
        inst.runOnMainSync {state.value=state.value.copy(messages=state.value.messages+MessageEntry("job:new","新回复只在底部出现，不打断正在阅读的位置。",20,state="completed"))}
        Thread.sleep(700);screenshot("new-reply-before-assert");unchanged("new-reply-anchor",before,anchor(scenario,before.character))
    }
    @Test fun streamingAppendPreservesTheLineBeingRead()=show {scenario,state->
        val before=readOlder(scenario);screenshot("before-stream-append")
        inst.runOnMainSync {state.value=state.value.copy(messages=state.value.messages.map {it.copy(text=it.text+"\n\n"+(91..110).joinToString("\n\n") {n->"段落 $n：实时增加的正文，不能移动先前正在阅读的段落。"})})}
        waitFor("New body did not render"){var ready=false;scenario.onActivity {a->ready=textView(a.window.decorView)?.text?.contains("段落 110：")==true};ready}
        Thread.sleep(400);screenshot("stream-append-before-assert");unchanged("stream-append-anchor",before,anchor(scenario,before.character))
    }
    @Test fun readerAtTheBottomFollowsANewReply()=show {_,state->
        inst.runOnMainSync {state.value=state.value.copy(messages=state.value.messages+MessageEntry("job:new","新回复应当直接出现在眼前。",20,state="completed"))}
        waitFor("Latest response not visible"){find("新回复应当直接出现在眼前。")?.isVisibleToUser==true}
        assertNull(find("最新消息"))
    }
    @Test fun earlierReplyKeepsItsAnchorAcrossMultipleNewerMessages()=show {scenario,state->
        inst.runOnMainSync {state.value=state.value.copy(messages=state.value.messages+(1..4).map {MessageEntry("job:recent-$it","较新的短回复 $it。",20L+it,state="completed")})}
        waitFor("Newer replies did not appear"){find("较新的短回复 4。")?.isVisibleToUser==true}
        val before=readOlder(scenario);screenshot("before-multiple-replies")
        inst.runOnMainSync {state.value=state.value.copy(messages=state.value.messages.map {if(it.id=="job:reading")it.copy(text=it.text+"\n\n"+"补充的实时段落不会推走旧正文。\n\n".repeat(20)) else it}+MessageEntry("job:newest","这也是新到的短回复。",30,state="completed"))}
        Thread.sleep(800);screenshot("multiple-replies-after");unchanged("multiple-replies-anchor",before,anchor(scenario,before.character))
    }
    @Test fun narrowLargeFontSoftwareKeyboardKeepsTheDraftAndSendControlVisible() {
        val repo=(inst.targetContext.applicationContext as OxApplication).repository;val previousDraft=repo.draft("qa-reading")
        val font=shell("settings get system font_scale");val ime=shell("settings get secure show_ime_with_hard_keyboard")
        val size=Regex("Override size: (\\d+x\\d+)").find(shell("wm size"))?.groupValues?.get(1)
        try {
            shell("wm size 880x1870");shell("settings put system font_scale 2.0");shell("settings put secure show_ime_with_hard_keyboard 1")
            waitFor("Narrow large-font system configuration missing"){val c=inst.targetContext.resources.configuration;c.fontScale>=1.99f&&c.screenWidthDp in 310..330}
            ActivityScenario.launch(AppActivity::class.java).use {scenario->
                scenario.onActivity {a->a.setContent {FactoryShell((a.application as OxApplication).repository,fixture().copy(messages=listOf(MessageEntry("job:short","保留会话空间",10,state="completed"))))}}
                waitFor("Composer missing"){nodes().any {it.isEditable}}
                val draft="键盘走查草稿，不要发送。".repeat(20)
                val editor=nodes().first {it.isEditable};assertTrue(editor.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                assertTrue(editor.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,android.os.Bundle().apply {putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,draft)}))
                var imeBottom=0;var navigationBottom=0;var previousIme=-1;var stableIme=0
                waitFor("Actual software keyboard did not appear") {
                    scenario.onActivity {a->val insets=androidx.core.view.ViewCompat.getRootWindowInsets(a.window.decorView)
                        imeBottom=if(insets?.isVisible(androidx.core.view.WindowInsetsCompat.Type.ime())==true)insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.ime()).bottom else 0
                        navigationBottom=insets?.getInsets(androidx.core.view.WindowInsetsCompat.Type.navigationBars())?.bottom?:0}
                    stableIme=if(imeBottom==previousIme)stableIme+1 else 0;previousIme=imeBottom
                    imeBottom>navigationBottom+120*inst.targetContext.resources.displayMetrics.density&&stableIme>=2
                }
                Thread.sleep(400);val display=inst.targetContext.resources.displayMetrics
                // Accessibility bounds are screen coordinates. Resource display
                // height excludes system bars on this API-30 emulator, while IME
                // insets include the navigation area: use the actual window.
                val windowBounds=Rect()
                scenario.onActivity {a->
                    val insets=checkNotNull(androidx.core.view.ViewCompat.getRootWindowInsets(a.window.decorView))
                    assertTrue(insets.isVisible(androidx.core.view.WindowInsetsCompat.Type.ime()))
                    imeBottom=insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.ime()).bottom
                    assertTrue("IME animation was not settled",imeBottom>navigationBottom+120*display.density)
                    if(android.os.Build.VERSION.SDK_INT>=30)windowBounds.set(a.windowManager.currentWindowMetrics.bounds)
                    else {val metrics=android.util.DisplayMetrics();a.windowManager.defaultDisplay.getRealMetrics(metrics);windowBounds.set(0,0,metrics.widthPixels,metrics.heightPixels)}
                }
                screenshot("narrow-large-font-keyboard")
                val targets=JSONArray()
                for(label in listOf("发送","更多发送选项")) {
                    // The labelled Icon is 24 dp inside its 48 dp button. Test
                    // the actual button target, including disabled send in this
                    // read-only fixture, not the decorative icon's bounds.
                    var target=find(label)
                    while(target!=null&&!target.isClickable&&target.className?.toString()!="android.widget.Button")target=target.parent
                    val bounds=Rect();checkNotNull(target).getBoundsInScreen(bounds)
                    targets.put(json("label" to label,"bounds" to bounds.toShortString(),"class" to target.className.toString(),"imeBottom" to imeBottom,"windowBounds" to windowBounds.toShortString(),"resourceDisplayHeight" to display.heightPixels,"density" to display.density))
                    File(inst.targetContext.filesDir,"qa-reading/keyboard-targets.json").writeText(targets.toString())
                    assertTrue("$label hidden by keyboard: $bounds",bounds.width()>=47.5f*display.density&&bounds.height()>=47.5f*display.density&&bounds.left>=windowBounds.left&&bounds.right<=windowBounds.right&&bounds.bottom<=windowBounds.bottom-imeBottom+1)
                }
                val status=Rect();checkNotNull(find("离线")).getBoundsInScreen(status)
                assertTrue("Chat status wrapped and inflated the header",status.width()>=status.height())
                assertEquals(draft,nodes().first {it.isEditable}.text.toString());screenshot("narrow-large-font-keyboard")
                inst.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK);Thread.sleep(300)
                assertEquals(draft,nodes().first {it.isEditable}.text.toString())
            }
        } finally {
            repo.saveDraft("qa-reading",previousDraft)
            if(font.matches(Regex("[0-9]+(\\.[0-9]+)?")))shell("settings put system font_scale $font") else shell("settings delete system font_scale")
            if(ime in listOf("0","1"))shell("settings put secure show_ime_with_hard_keyboard $ime") else shell("settings delete secure show_ime_with_hard_keyboard")
            shell(if(size==null)"wm size reset" else "wm size $size")
            waitFor("Original system font did not restore"){kotlin.math.abs(inst.targetContext.resources.configuration.fontScale-(font.toFloatOrNull()?:1f))<.02f}
        }
    }
}
