package cn.oxfactory.mobile.preview

import android.graphics.Bitmap
import android.text.Spanned
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.noties.markwon.ext.latex.JLatexAsyncDrawableSpan
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import ru.noties.jlatexmath.JLatexMathDrawable
import java.io.File
import java.io.FileInputStream

/** Offline fixtures only. Checks real rendered drawables, not just the existence of span placeholders. */
@RunWith(AndroidJUnit4::class)
class MarkdownUiTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    @Before fun isolated() {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish")) {"Disposable emulator only"}
        assertFalse((inst.targetContext.applicationContext as OxApplication).repository.state.value.authenticated)
    }
    private fun waitFor(message:String,test:()->Boolean) {
        val deadline=System.currentTimeMillis()+15000
        while(System.currentTimeMillis()<deadline) { if(test())return;Thread.sleep(100) }
        throw AssertionError(message)
    }
    private fun shell(command:String)=inst.uiAutomation.executeShellCommand(command).use {p->FileInputStream(p.fileDescriptor).use {String(it.readBytes()).trim()}}
    private fun spans(text:CharSequence)=if(text is Spanned) text.getSpans(0,text.length,JLatexAsyncDrawableSpan::class.java).toList() else emptyList()
    private fun textView(view:View):TextView? {
        if(view is TextView && view.text.startsWith("复杂正文走查"))return view
        if(view is ViewGroup)for(i in 0 until view.childCount)textView(view.getChildAt(i))?.let{return it}
        return null
    }
    private fun fixture(body:String):HubUiState {
        val worker=json("id" to "qa-markdown","name" to "正文走查","status" to "idle")
        val device=HubDevice("qa-markdown-device","本地走查",false,"viewer",json("workers" to JSONArray(listOf(worker))))
        return HubUiState(ready=true,hasCache=true,account="qa-markdown-only",selected=device.id,devices=listOf(device),activeWorker="qa-markdown",
            messages=listOf(MessageEntry("job:markdown",body,10,state="completed")))
    }
    private fun evidence(name:String) {
        inst.uiAutomation.takeScreenshot()?.let {b->
            File(inst.targetContext.filesDir,"qa-markdown/$name.png").apply {parentFile!!.mkdirs()}.outputStream().use {b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()
        }
    }

    @Test fun realPluginChainPreservesCodePricesAndLinkDestinations() {
        val markwon=nativeMarkwon(inst.targetContext,android.graphics.Color.BLACK)
        val source="``\$code\$``\n\n````md\n```\n\$fence\$\n````\n\n    \\[indented\\]\n\n[资料](https://example.com/\$path\$)\n\n价格 \$12.50\$，公式 \$x^2\$、\\(y^2\\)。\n\n\\[\\frac{a}{b}\\]"
        val parsed=markwon.toMarkdown(source)
        assertEquals(3,spans(parsed).size)
        assertTrue(parsed.contains("\$code\$"));assertTrue(parsed.contains("\$fence\$"))
        assertTrue(parsed.contains("\\[indented\\]"));assertTrue(parsed.contains("\$12.50\$"))
        val links=parsed.getSpans(0,parsed.length,android.text.style.URLSpan::class.java)
        assertEquals(listOf("https://example.com/\$path\$"),links.map{it.url})
    }

    @Test fun realPluginCannotBypassRejectedMathOrHidePartialBlocks() {
        val markwon=nativeMarkwon(inst.targetContext,android.graphics.Color.BLACK)
        listOf("\$\$\\input{file}\$\$","\\[\\newcommand{\\x}{a}\\]","$$\n\\includegraphics{file}\n$$","\\[\nx+y","$$\n"+"x".repeat(2001)+"\n$$").forEach { source ->
            val parsed=markwon.toMarkdown(source)
            assertTrue(source.take(30),spans(parsed).isEmpty())
            assertEquals(source,parsed.toString())
        }
    }

    private fun liveDrawables(name:String) {
        val body="## 复杂正文走查\n\n**清楚阅读，不改写代码。**\n\n``\$price\$`` · 价格 \$12.50\$\n\n| 项目 | 结果 |\n| --- | --- |\n| 公式 | 已验证 |\n\n内联：\$x^2+y^2\$，\\(\\sqrt{2}\\)\n\n\\[\\frac{a+b}{c+d} = \\sum_{i=1}^{n} i\\]"
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            scenario.onActivity {a->a.setContent {FactoryShell((a.application as OxApplication).repository,fixture(body))}}
            waitFor("Actual math bitmaps never loaded") {
                var ready=false
                scenario.onActivity {a-> textView(a.window.decorView)?.let {v->
                    val math=spans(v.text)
                    ready=math.size==3 && math.all {it.drawable.hasResult() && it.drawable.result is JLatexMathDrawable}
                } };ready
            }
            Thread.sleep(300)
            scenario.onActivity {a->
                val v=checkNotNull(textView(a.window.decorView));val available=v.width-v.paddingLeft-v.paddingRight
                val math=spans(v.text)
                assertTrue(v.text.contains("\$price\$"));assertTrue(v.text.contains("\$12.50\$"))
                math.forEach {span->
                    val r=span.drawable.bounds
                    assertTrue("Formula missing/clipped: $r / $available",r.width()>0&&r.height()>0&&r.width()<=available)
                }
                File(a.filesDir,"qa-markdown/$name.json").apply {parentFile!!.mkdirs()}.writeText(json(
                    "screenWidthDp" to a.resources.configuration.screenWidthDp,"fontScale" to a.resources.configuration.fontScale,
                    "viewWidth" to available,"formulaWidths" to JSONArray(math.map{it.drawable.bounds.width()}),
                    "actualMathDrawables" to math.size,"literalCodeAndCurrencyPreserved" to true).toString())
            }
            evidence(name)
        }
    }

    @Test fun actualFormulasRenderInConversation()=liveDrawables("conversation")

    @Test fun actualFormulasFitAt320DpWithDoubleFont() {
        val font=shell("settings get system font_scale")
        val size=Regex("Override size: (\\d+x\\d+)").find(shell("wm size"))?.groupValues?.get(1)
        val originalWidth=inst.targetContext.resources.displayMetrics.widthPixels
        try {
            shell("wm size 880x1870");shell("settings put system font_scale 2.0")
            waitFor("Narrow configuration not applied") {inst.targetContext.resources.configuration.let {it.screenWidthDp in 310..330&&it.fontScale>=1.99f}}
            liveDrawables("narrow")
        } finally {
            if(font.matches(Regex("[0-9]+(\\.[0-9]+)?")))shell("settings put system font_scale $font") else shell("settings delete system font_scale")
            shell(if(size==null)"wm size reset" else "wm size $size")
            waitFor("Display did not restore") {inst.targetContext.resources.let {it.displayMetrics.widthPixels==originalWidth&&kotlin.math.abs(it.configuration.fontScale-(font.toFloatOrNull()?:1f))<.02f}}
        }
    }

    @Test fun streamingFormulaAppearsOnlyAfterClosingDelimiter() {
        val state=mutableStateOf(fixture("## 复杂正文走查\n\n\\[\n\\frac{a}{b}"))
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            scenario.onActivity {a->a.setContent {FactoryShell((a.application as OxApplication).repository,state.value)}}
            waitFor("Partial formula text missing") {
                var ready=false;scenario.onActivity {a->textView(a.window.decorView)?.let{ready=it.text.contains("\\frac{a}{b}")&&spans(it.text).isEmpty()}};ready
            }
            inst.runOnMainSync {state.value=state.value.copy(messages=state.value.messages.map{it.copy(text=it.text+"\n\\]")})}
            waitFor("Completed formula did not become a rendered drawable") {
                var ready=false;scenario.onActivity {a->textView(a.window.decorView)?.let{v->ready=spans(v.text).singleOrNull()?.drawable?.result is JLatexMathDrawable}};ready
            }
            evidence("streaming-completed")
        }
    }
}
