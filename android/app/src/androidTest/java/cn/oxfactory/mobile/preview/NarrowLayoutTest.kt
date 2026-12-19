package cn.oxfactory.mobile.preview

import android.graphics.Bitmap
import android.graphics.Rect
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Before
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.FileInputStream

/** Real 320 dp / 2x Android configuration, synthetic read-only UI data only. */
@RunWith(AndroidJUnit4::class)
class NarrowLayoutTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private var originalFont="1.0"
    private var originalSize:String?=null
    private var originalWidth=0
    private var choiceTextWidth=0
    private fun shell(command:String)=inst.uiAutomation.executeShellCommand(command).use {p->FileInputStream(p.fileDescriptor).use {String(it.readBytes()).trim()}}
    @Before fun configureOwnedEmulator() {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish")) {"Never change the physical phone display"}
        originalFont=shell("settings get system font_scale")
        originalWidth=inst.targetContext.resources.displayMetrics.widthPixels
        originalSize=Regex("Override size: (\\d+x\\d+)").find(shell("wm size"))?.groupValues?.get(1)
        shell("wm size 880x1870");shell("settings put system font_scale 2.0")
        waitFor("Real narrow/large-font configuration missing") {
            val c=inst.targetContext.resources.configuration;c.screenWidthDp in 310..330&&c.fontScale>=1.99f
        }
        assertFalse("UI fixtures must not borrow a real login",(inst.targetContext.applicationContext as OxApplication).repository.state.value.authenticated)
    }
    @After fun restoreDisplay() {
        if(android.os.Build.HARDWARE !in listOf("ranchu","goldfish"))return
        if(originalFont.matches(Regex("[0-9]+(\\.[0-9]+)?")))shell("settings put system font_scale $originalFont") else shell("settings delete system font_scale")
        shell(if(originalSize==null)"wm size reset" else "wm size $originalSize")
        waitFor("Original display configuration did not restore") {
            val r=inst.targetContext.resources
            kotlin.math.abs(r.configuration.fontScale-(originalFont.toFloatOrNull()?:1f))<.02f&&r.displayMetrics.widthPixels==originalWidth
        }
    }
    private fun nodes():List<AccessibilityNodeInfo> {
        val rows=mutableListOf<AccessibilityNodeInfo>()
        fun visit(n:AccessibilityNodeInfo?){if(n==null)return;rows.add(n);for(i in 0 until n.childCount)visit(n.getChild(i))}
        val root=inst.uiAutomation.rootInActiveWindow;root?.refresh();visit(root);return rows
    }
    private fun find(value:String)=nodes().firstOrNull {it.text?.toString()==value||it.contentDescription?.toString()==value}
    private fun waitFor(message:String,condition:()->Boolean){val end=System.currentTimeMillis()+12000;while(System.currentTimeMillis()<end){if(condition())return;Thread.sleep(100)};throw AssertionError(message)}
    private fun click(value:String){waitFor("Missing $value"){find(value)!=null};var n=find(value);while(n!=null&&!n.isClickable)n=n.parent;assertTrue(n?.performAction(AccessibilityNodeInfo.ACTION_CLICK)==true);Thread.sleep(300)}
    private fun bounds(value:String):Rect {
        waitFor("Missing $value"){find(value)!=null};return Rect().also {find(value)!!.getBoundsInScreen(it)}
    }
    private fun screenshot(name:String){inst.uiAutomation.takeScreenshot()?.let {b->File(inst.targetContext.filesDir,"qa-narrow/$name.png").apply {parentFile!!.mkdirs()}.outputStream().use {b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()}}
    private fun visible(value:String) {
        val r=bounds(value);val d=inst.targetContext.resources.displayMetrics
        assertTrue("$value clipped or missing at 320 dp/2x: $r",r.width()>0&&r.height()>0&&r.left>=0&&r.top>=0&&r.right<=d.widthPixels&&r.bottom<=d.heightPixels)
    }
    private fun fixture():HubUiState {
        val worker=json("id" to "qa-narrow-only","name" to "很长很长的员工显示名称与备注不能挤坏手机界面","status" to "idle","effectiveAttention" to "follow",
            "lastTalkReply" to json("contentPreview" to "https://example.invalid/"+"unbroken_path_".repeat(16)))
        val device=HubDevice("qa-narrow-device","很长的工厂名称 · 仅限离线布局测试",false,"viewer",json("workers" to JSONArray(listOf(worker))))
        return HubUiState(ready=true,hasCache=true,account="qa-narrow-only",selected=device.id,devices=listOf(device),
            usage=json("report" to json("date" to "2026-11-02","totals" to json("inputTokens" to 64_123_456_789L,"outputTokens" to 22_987_654_321L,"cachedInputTokens" to 45_111_222_333L),"workers" to JSONArray()),
                "trend" to json("days" to JSONArray())))
    }
    private fun show(s:HubUiState,block:(ActivityScenario<AppActivity>)->Unit) {
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            scenario.onActivity {a->a.setContent {
                FactoryTheme(s.theme) {
                    val measurer=rememberTextMeasurer()
                    val width=measurer.measure("30 天",MaterialTheme.typography.labelLarge,maxLines=1,softWrap=false).size.width
                    SideEffect {choiceTextWidth=width}
                    FactoryShell((a.application as OxApplication).repository,s)
                }
            }}
            block(scenario)
        }
    }
    @Test fun pageTitleAndDevicePickerStayHorizontalAtLargeFont()=show(fixture()) {
        waitFor("Employee list missing"){find("员工排序")!=null};screenshot("header-before-assert")
        val title=bounds("员工")
        assertTrue("Page title wrapped vertically beside long device name: $title",title.width()>=title.height())
        visible("刷新");visible("发送记录");click("设置");screenshot("settings-large-font")
        val settings=bounds("设置");assertTrue(settings.width()>=settings.height());visible("连接与设备")
    }
    @Test fun everyUsageMetricFitsWithoutLosingTheLastColumn()=show(fixture()) {
        click("用量");waitFor("Usage card missing"){find(formatTokens(87_111_111_110L))!=null};screenshot("usage-before-assert")
        listOf("输入","输出","输入缓存",formatTokens(64_123_456_789L),formatTokens(22_987_654_321L),formatTokens(45_111_222_333L)).forEach(::visible)
        val total=bounds(formatTokens(87_111_111_110L));val density=inst.targetContext.resources.displayMetrics.density
        assertTrue("Usage total wrapped over multiple lines: $total",total.height()<=128*density)
    }
    @Test fun trendOptionsStayReadableAndBothRemainSelectable()=show(fixture()) {
        click("用量");waitFor("Trend option missing"){find("30 天")!=null}
        screenshot("trend-options-before-assert")
        val width=bounds("30 天").width()
        File(inst.targetContext.filesDir,"qa-narrow/trend-label.json").writeText(json("visibleWidthPx" to width,"resolvedComposeWidthPx" to choiceTextWidth,"fontScale" to inst.targetContext.resources.configuration.fontScale).toString())
        assertTrue("Short option was ellipsized: visible=$width expected=$choiceTextWidth",choiceTextWidth>0&&width+1>=choiceTextWidth)
        click("30 天");click("7 天");screenshot("trend-options-large-font")
    }
}
