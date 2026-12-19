package cn.oxfactory.mobile.preview

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.text.Spanned
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.TextView
import androidx.activity.compose.setContent
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.noties.markwon.ext.latex.JLatexAsyncDrawableSpan
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.FileInputStream

@RunWith(AndroidJUnit4::class)
class ChatFontUiTest {
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private val repo get() = (inst.targetContext.applicationContext as OxApplication).repository
    private var original = ChatFont.SYSTEM
    @Before fun isolated() {
        check(android.os.Build.HARDWARE in listOf("ranchu", "goldfish"))
        assertFalse(repo.state.value.authenticated)
        original = repo.state.value.chatFont
        repo.chatFont(ChatFont.SYSTEM)
    }
    @After fun restore() { repo.chatFont(original) }
    private fun waitFor(message: String, test: () -> Boolean) {
        val end = System.currentTimeMillis() + 15000
        while (System.currentTimeMillis() < end) { if (test()) return; Thread.sleep(100) }
        throw AssertionError(message)
    }
    private fun nodes(): List<AccessibilityNodeInfo> = buildList {
        fun visit(n: AccessibilityNodeInfo?) { if (n == null) return; add(n); for (i in 0 until n.childCount) visit(n.getChild(i)) }
        visit(inst.uiAutomation.rootInActiveWindow)
    }
    private fun find(s: String) = nodes().firstOrNull { it.text?.toString() == s || it.contentDescription?.toString() == s }
    private fun click(s: String) {
        waitFor("Missing $s") { find(s) != null }
        var n = find(s)
        while (n != null && !n.isClickable) n = n.parent
        assertTrue("Not clickable: $s", n?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true)
        Thread.sleep(180)
    }
    private fun textViews(root: View): List<TextView> = buildList {
        if (root is TextView) add(root)
        if (root is ViewGroup) for (i in 0 until root.childCount) addAll(textViews(root.getChildAt(i)))
    }
    private fun screenshot(name: String) {
        inst.uiAutomation.takeScreenshot()?.let { b ->
            File(inst.targetContext.filesDir, "qa-chat-font/$name.png").apply { parentFile!!.mkdirs() }.outputStream().use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
            b.recycle()
        }
    }
    private fun fixture(font: ChatFont = ChatFont.SYSTEM, active: Boolean = false): HubUiState {
        val worker = json("id" to "qa-font", "name" to "字体走查", "status" to "idle")
        val d = HubDevice("qa-font-device", "离线走查", false, "viewer", json("workers" to JSONArray(listOf(worker))))
        return HubUiState(ready = true, hasCache = true, account = "qa-font-only", devices = listOf(d), selected = d.id,
            activeWorker = if (active) "qa-font" else "", chatFont = font)
    }
    private fun verifyBody(scenario: ActivityScenario<AppActivity>, prefix: String, font: ChatFont, tail: String) {
        val expected = ChatTypefaces.load(inst.targetContext, font)
        waitFor("Actual $font body/layout missing") {
            var ok = false
            scenario.onActivity { a -> ok = textViews(a.window.decorView).any { it.text.startsWith(prefix) && it.text.contains(tail) && it.typeface == expected && it.layout != null } }
            ok
        }
        Thread.sleep(300)
        scenario.onActivity { a ->
            val v = textViews(a.window.decorView).first { it.text.startsWith(prefix) }
            val l = checkNotNull(v.layout)
            assertTrue("Narrow text layout", l.width >= v.width - v.compoundPaddingLeft - v.compoundPaddingRight - 2)
            assertTrue("Clipped height", v.height >= l.height + v.compoundPaddingTop + v.compoundPaddingBottom - 2)
            assertEquals(v.text.length, l.getLineEnd(l.lineCount - 1))
        }
    }
    @Test fun settingsPreviewUsesActualFontsAndRemembersSelection() {
        ActivityScenario.launch(AppActivity::class.java).use { scenario ->
            scenario.onActivity { a -> a.setContent { val state by repo.state.collectAsState(); FactoryShell(repo, fixture(state.chatFont)) } }
            click("设置"); click("聊天字体")
            for (font in listOf(ChatFont.SERIF, ChatFont.KAI, ChatFont.SYSTEM)) {
                click(font.label)
                verifyBody(scenario, "春风", font, "Stay curious")
                waitFor("Preview math did not finish after font selection") {
                    var ready = false
                    scenario.onActivity { a ->
                        val v = textViews(a.window.decorView).first { it.text.startsWith("春风") }
                        val spans = (v.text as? Spanned)?.getSpans(0, v.text.length, JLatexAsyncDrawableSpan::class.java).orEmpty()
                        ready = spans.size == 1 && spans.all { it.drawable.hasResult() && it.drawable.bounds.width() in 1..v.width }
                    }; ready
                }
                Thread.sleep(150)
                assertEquals(font, repo.state.value.chatFont)
                assertEquals(font.id, inst.targetContext.getSharedPreferences("native-settings", 0).getString("chat-font", null))
                screenshot("preview-${font.id}")
            }
            click("楷体"); verifyBody(scenario, "春风", ChatFont.KAI, "Stay curious")
            click("字体许可")
            waitFor("Bundled license text missing") { nodes().any { it.text?.toString()?.contains("Copyright 2012 Google Inc.") == true } }
            click("关闭")
            click("返回设置"); click("聊天字体"); verifyBody(scenario, "春风", ChatFont.KAI, "Stay curious")
            // Both OEM back and explicit back must leave an immediately usable setting.
            assertTrue(inst.uiAutomation.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK))
            waitFor("System back did not return to settings") { find("返回设置") == null && find("聊天字体") != null }
            click("聊天字体"); verifyBody(scenario, "春风", ChatFont.KAI, "Stay curious")
        }
    }
    @Test fun packagedFacesReallyChangeChineseAndEnglishGlyphsWithFallback() {
        fun raster(face: Typeface, text: String): IntArray {
            val b = Bitmap.createBitmap(1100, 100, Bitmap.Config.ARGB_8888)
            val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { typeface = face; textSize = 50f; color = Color.BLACK }
            val canvas = Canvas(b); canvas.drawColor(Color.WHITE); canvas.drawText(text, 5f, 65f, p)
            return IntArray(b.width * b.height).also { b.getPixels(it, 0, b.width, 0, 0, b.width, b.height); b.recycle() }
        }
        for (font in listOf(ChatFont.SERIF, ChatFont.KAI)) {
            val face = ChatTypefaces.load(inst.targetContext, font)
            assertNotEquals(Typeface.DEFAULT, face)
            for (sample in listOf("春风又绿江南岸", "Stay curious. 0123456789")) {
                val a = raster(Typeface.DEFAULT, sample); val b = raster(face, sample)
                assertTrue("$font only changed a label, not glyphs", a.indices.count { a[it] != b[it] } > 1000)
            }
            val paint = Paint().apply { typeface = face; textSize = 40f }
            for (sample in listOf("中", "體", "龘", "😀", "한")) assertTrue("Missing fallback for $sample", paint.hasGlyph(sample))
        }
    }
    @Test fun switchingLiveBodyKeepsTablesCodeMathAndCorrectLayout() {
        val body = "字体实时正文\n\n**粗体保留**，`val price = 12.50`，价格 \$12.50\$。\n\n| 字体 | 结果 |\n| --- | --- |\n| 中文 English | 完整 |\n\n内联 \\(x^2+y^2\\)\n\n\\[\\frac{a+b}{c+d}\\]\n\n" + "来回阅读依然完整。".repeat(12) + "正文尾部"
        val state = mutableStateOf(fixture(active = true).copy(messages = listOf(MessageEntry("public:font:0", body, 1, kind = "progress", state = "running", progressOnly = true))))
        ActivityScenario.launch(AppActivity::class.java).use { scenario ->
            scenario.onActivity { a -> a.setContent { FactoryShell(repo, state.value) } }
            for (font in listOf(ChatFont.SERIF, ChatFont.KAI, ChatFont.SYSTEM, ChatFont.KAI)) {
                inst.runOnMainSync { state.value = state.value.copy(chatFont = font) }
                verifyBody(scenario, "字体实时正文", font, "正文尾部")
                waitFor("Formula bitmaps absent after font switch") {
                    var loaded = false
                    scenario.onActivity { a ->
                        val v = textViews(a.window.decorView).first { it.text.startsWith("字体实时正文") }
                        val math = (v.text as? Spanned)?.getSpans(0, v.text.length, JLatexAsyncDrawableSpan::class.java).orEmpty()
                        loaded = math.size == 2 && math.all { it.drawable.hasResult() && it.drawable.bounds.width() in 1..v.width }
                    }; loaded
                }
                scenario.onActivity { a ->
                    val v = textViews(a.window.decorView).first { it.text.startsWith("字体实时正文") }
                    assertTrue(v.text.contains("val price = 12.50")); assertTrue(v.text.contains("\$12.50\$"))
                    v.forceLayout(); v.measure(View.MeasureSpec.makeMeasureSpec(1, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)); v.invalidate()
                }
                verifyBody(scenario, "字体实时正文", font, "正文尾部")
                screenshot("body-${font.id}")
            }
        }
    }
    @Test fun defaultMarkdownOutsideChatDoesNotInheritThePreference() {
        repo.chatFont(ChatFont.KAI)
        ActivityScenario.launch(AppActivity::class.java).use { scenario ->
            scenario.onActivity { a -> a.setContent { FactoryTheme("paper") { NativeMarkdown("邮箱正文不改变字体。") } } }
            verifyBody(scenario, "邮箱正文", ChatFont.SYSTEM, "字体。")
        }
    }
    @Test fun narrowDoubleSystemFontKeepsFontSettingsReachable() {
        fun shell(s: String) = inst.uiAutomation.executeShellCommand(s).use { p -> FileInputStream(p.fileDescriptor).use { String(it.readBytes()).trim() } }
        val old = shell("settings get system font_scale")
        val size = Regex("Override size: (\\d+x\\d+)").find(shell("wm size"))?.groupValues?.get(1)
        try {
            shell("wm size 880x1870"); shell("settings put system font_scale 2.0")
            waitFor("Narrow configuration not ready") { inst.targetContext.resources.configuration.let { it.screenWidthDp in 310..330 && it.fontScale >= 1.99f } }
            ActivityScenario.launch(AppActivity::class.java).use { scenario ->
                scenario.onActivity { a -> a.setContent { val s by repo.state.collectAsState(); FactoryShell(repo, fixture(s.chatFont)) } }
                click("设置"); click("聊天字体")
                click("楷体"); verifyBody(scenario, "春风", ChatFont.KAI, "Stay curious")
                screenshot("narrow-kai")
                // The page scrolls; options do not form a clipped horizontal segment.
                assertNotNull(find("系统默认")); assertNotNull(find("宋体")); assertNotNull(find("楷体"))
            }
        } finally {
            shell(if (old.matches(Regex("[0-9]+(\\.[0-9]+)?"))) "settings put system font_scale $old" else "settings delete system font_scale")
            shell(if (size == null) "wm size reset" else "wm size $size")
        }
    }
}
