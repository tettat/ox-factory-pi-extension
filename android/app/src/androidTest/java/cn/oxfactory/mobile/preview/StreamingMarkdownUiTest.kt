package cn.oxfactory.mobile.preview

import android.graphics.Bitmap
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.TextView
import androidx.activity.compose.setContent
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

/** Actual Compose LazyColumn + Android TextView layout, not a Markdown parser snapshot. */
@RunWith(AndroidJUnit4::class)
class StreamingMarkdownUiTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    @Before fun isolated(){check(android.os.Build.HARDWARE in listOf("ranchu","goldfish"));assertFalse((inst.targetContext.applicationContext as OxApplication).repository.state.value.authenticated)}
    private fun waitFor(message:String,test:()->Boolean){val end=System.currentTimeMillis()+15000;while(System.currentTimeMillis()<end){if(test())return;Thread.sleep(100)};throw AssertionError(message)}
    private fun nodes():List<AccessibilityNodeInfo>{val all=mutableListOf<AccessibilityNodeInfo>();fun visit(n:AccessibilityNodeInfo?){if(n==null)return;all+=n;for(i in 0 until n.childCount)visit(n.getChild(i))};val root=inst.uiAutomation.rootInActiveWindow;root?.refresh();visit(root);return all}
    private fun find(s:String)=nodes().firstOrNull {it.text?.toString()==s || it.contentDescription?.toString()==s}
    private fun views(root:View):List<TextView> = buildList {if(root is TextView)add(root);if(root is ViewGroup)for(i in 0 until root.childCount)addAll(views(root.getChildAt(i)))}
    private fun fixture(body:String):HubUiState {
        val w=json("id" to "qa-stream","name" to "实时消息布局走查","status" to "running")
        val d=HubDevice("qa-stream-device","离线走查",false,"viewer",json("workers" to JSONArray(listOf(w))))
        val rows=(0..16).map {MessageEntry("public:old:$it","历史消息 $it\n\n"+"旧正文保持正常宽度。".repeat(12),it.toLong(),kind="progress",state="completed",jobId="old",progressOnly=true)}+
            MessageEntry("job:j","",30,state="running",jobId="j",progressOnly=true)+MessageEntry("public:j:0",body,31,kind="progress",state="running",jobId="j",progressOnly=true)
        return HubUiState(ready=true,hasCache=true,account="qa-stream-only",selected=d.id,devices=listOf(d),activeWorker="qa-stream",messages=rows)
    }
    private fun output(name:String)=File(inst.targetContext.filesDir,"qa-stream/$name").apply {parentFile!!.mkdirs()}
    private fun screenshot(name:String){inst.uiAutomation.takeScreenshot()?.let {b->output("$name.png").outputStream().use {b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()}}
    private fun verify(scenario:ActivityScenario<AppActivity>,prefix:String,marker:String):Int {
        var width=0
        waitFor("Rendered body missing: $marker") {var ready=false;scenario.onActivity {a->ready=views(a.window.decorView).any {it.text.startsWith(prefix) && it.text.contains(marker) && it.layout!=null}};ready}
        Thread.sleep(250)
        scenario.onActivity {a->
            val v=views(a.window.decorView).first {it.text.startsWith(prefix)};val l=checkNotNull(v.layout)
            width=v.width
            val available=a.resources.displayMetrics.widthPixels
            output("$prefix-${System.nanoTime()}.json").writeText(json("width" to width,"layoutWidth" to l.width,"height" to v.height,"layoutHeight" to l.height,"lines" to l.lineCount,"characters" to v.text.length,"screenWidthDp" to a.resources.configuration.screenWidthDp,"fontScale" to a.resources.configuration.fontScale).toString())
            assertTrue("Body shrank to a narrow vertical strip: $width / $available",width>available*.65f)
            assertTrue("Text layout narrower than its view",l.width>=width-v.paddingLeft-v.paddingRight-2)
            assertEquals("Last characters were clipped by line limits",v.text.length,l.getLineEnd(l.lineCount-1))
            assertTrue("TextView height truncates its measured lines",v.height>=l.height+v.compoundPaddingTop+v.compoundPaddingBottom-2)
            // A particular line can legitimately be a blank paragraph separator.
            assertTrue("Every line was reduced to a character-wide strip",(0 until l.lineCount).maxOf {l.getLineEnd(it)-l.getLineStart(it)}>3)
        }
        return width
    }
    private fun exercise(name:String) {
        val partial="## 实时布局\n\n开始检查。"
        val body="## 实时布局\n\n这是应当保持横向正常排版的实时消息。".repeat(1)+
            "\n\n- 第一项：列表不会把整个消息挤成窄列\n- 第二项：**粗体** 和 `code`\n\n| 项目 | 结果 |\n| --- | --- |\n| 布局 | 正常 |\n\n内联 \$x^2\$ 和 \\[\\frac{a+b}{c+d}\\]\n\n"+
            "实时正文的后续部分不应消失。".repeat(20)+"正文尾部标记"
        val state=mutableStateOf(fixture(partial))
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            scenario.onActivity {a->a.setContent {FactoryShell((a.application as OxApplication).repository,state.value)}}
            verify(scenario,"实时布局","开始检查")
            inst.runOnMainSync {state.value=state.value.copy(messages=state.value.messages.map {if(it.id=="public:j:0")it.copy(text=body) else it})}
            val initial=verify(scenario,"实时布局","正文尾部标记");screenshot("$name-expanded")
            repeat(4){cycle->
                repeat(4){val list=nodes().firstOrNull {it.isScrollable && it.actionList.any {a->a.id==AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD}};assertNotNull(list);assertTrue(list!!.performAction(AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD));Thread.sleep(200)}
                waitFor("Latest shortcut missing"){find("最新消息")!=null}
                var button=find("最新消息");while(button!=null&&!button.isClickable)button=button.parent
                assertTrue(button?.performAction(AccessibilityNodeInfo.ACTION_CLICK)==true)
                waitFor("Latest shortcut did not settle"){find("最新消息")==null}
                assertEquals("Width changed after leaving/re-entering the list",initial,verify(scenario,"实时布局","正文尾部标记"))
                screenshot("$name-return-$cycle")
            }
            inst.runOnMainSync {state.value=state.value.copy(messages=state.value.messages+
                MessageEntry("request:steer","请继续检查",32,true,"request",state="steer_accepted",jobId="s")+
                MessageEntry("public:j:1","## 插话后回复\n\n"+"新的实时消息也应使用完整宽度。".repeat(12)+"插话尾部",33,kind="progress",state="running",jobId="j",progressOnly=true))}
            verify(scenario,"插话后回复","插话尾部");assertNull(find("排队中"));screenshot("$name-steer")
            inst.runOnMainSync {state.value=state.value.copy(messages=state.value.messages.map {if(it.id=="job:j")it.copy(text="## 最终回复\n\n"+"最终结果应当稳定显示。".repeat(15)+"最终尾部",time=34,state="completed",progressOnly=false) else it})}
            verify(scenario,"最终回复","最终尾部");screenshot("$name-completed")
        }
    }
    @Test fun liveCardsKeepWidthAndAllTextAcrossUpdatesAndRepeatedScrolls()=exercise("normal")
    @Test fun nonDisplayMeasurementCannotPoisonVisibleParagraph() {
        val body="我在继续推进，不恢复定时任务。刚确认两点：\n\n"+
            "- **排版**：正文应使用气泡的实际宽度，不应一字一行。\n- **后续**：实时更新、滚动离屏和重新进入仍应显示完整内容。\n\n"+
            "完整正文不能因为临时测量而丢失。".repeat(10)+"正文末尾仍在。"
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            scenario.onActivity {a->a.setContent {FactoryShell((a.application as OxApplication).repository,fixture(body))}}
            verify(scenario,"我在继续","正文末尾仍在。")
            scenario.onActivity {a->
                val v=views(a.window.decorView).first {it.text.startsWith("我在继续")}
                // Simulate a non-display/intrinsic probe after the real Compose layout.
                // Public View API only; the actual displayed bounds remain unchanged.
                v.forceLayout();v.measure(View.MeasureSpec.makeMeasureSpec(1,View.MeasureSpec.EXACTLY),View.MeasureSpec.makeMeasureSpec(0,View.MeasureSpec.UNSPECIFIED));v.invalidate()
            }
            Thread.sleep(350);screenshot("reported-nondisplay-probe")
            verify(scenario,"我在继续","正文末尾仍在。")
        }
    }
    @Test fun reportedChineseParagraphGrowingFromOneCharacterKeepsLayout() {
        // The user-reported paragraph starts with one streamed Chinese character,
        // unlike the previous synthetic fixture which always starts with a heading.
        val body="我在继续推进，不恢复定时任务。刚确认两点：\n\n"+
            "- **解码**：小规模门级测试通过，高成本门从36降到18；下一步核实能否迁入正式电路，不能直接当作整题降50%。\n"+
            "- **化学**：新优化器让拟合误差降了1.29%，但资源指标变差，暂不选它。我会先打通当前候选的编码和真实成本计数，再决定往哪里优化。\n\n"+
            "倒数平方根、解码各两位专岗保持独立，不再抽去做化学。"
        val state=mutableStateOf(fixture("我"))
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            scenario.onActivity {a->a.setContent {FactoryShell((a.application as OxApplication).repository,state.value)}}
            waitFor("First streamed character missing"){var ready=false;scenario.onActivity {a->ready=views(a.window.decorView).any {it.text.toString()=="我"&&it.layout!=null}};ready}
            for(n in listOf(4,9,16,24,55,100,body.length)) {
                val expected=nativeMarkwon(inst.targetContext,android.graphics.Color.BLACK).toMarkdown(body.take(n)).toString()
                inst.runOnMainSync {state.value=state.value.copy(messages=state.value.messages.map {if(it.id=="public:j:0")it.copy(text=body.take(n))else it})}
                waitFor("Stream prefix $n not applied"){var ready=false;scenario.onActivity {a->ready=views(a.window.decorView).any {it.text.toString()==expected}};ready}
                screenshot("reported-prefix-$n")
                if(n==body.length)verify(scenario,"我在继续","不再抽去做化学。")
            }
            repeat(6){cycle->
                repeat(4){val list=nodes().firstOrNull {it.isScrollable&&it.actionList.any{a->a.id==AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD}};assertNotNull(list);assertTrue(list!!.performAction(AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD));Thread.sleep(150)}
                waitFor("Latest shortcut missing"){find("最新消息")!=null}
                var button=find("最新消息");while(button!=null&&!button.isClickable)button=button.parent
                assertTrue(button?.performAction(AccessibilityNodeInfo.ACTION_CLICK)==true)
                waitFor("Latest did not settle"){find("最新消息")==null};screenshot("reported-return-$cycle")
                verify(scenario,"我在继续","不再抽去做化学。")
            }
        }
    }
    @Test fun narrowDoubleFontKeepsWidthAcrossRepeatedScrolls() {
        fun shell(s:String)=inst.uiAutomation.executeShellCommand(s).use {p->FileInputStream(p.fileDescriptor).use {String(it.readBytes()).trim()}}
        val font=shell("settings get system font_scale");val size=Regex("Override size: (\\d+x\\d+)").find(shell("wm size"))?.groupValues?.get(1)
        val width=inst.targetContext.resources.displayMetrics.widthPixels
        try {shell("wm size 880x1870");shell("settings put system font_scale 2.0");waitFor("Real narrow/font configuration missing"){val c=inst.targetContext.resources.configuration;c.screenWidthDp in 310..330 && c.fontScale>=1.99f};exercise("narrow")}
        finally {shell(if(font.matches(Regex("[0-9]+(\\.[0-9]+)?")))"settings put system font_scale $font" else "settings delete system font_scale");shell(if(size==null)"wm size reset" else "wm size $size");waitFor("Original display restore failed"){val r=inst.targetContext.resources;r.displayMetrics.widthPixels==width && kotlin.math.abs(r.configuration.fontScale-(font.toFloatOrNull()?:1f))<.02f}}
    }
}
