package cn.oxfactory.mobile.preview

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Rect
import android.os.Build
import android.view.WindowInsets as PlatformInsets
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class SnackbarInsetsUiTest {
    private val instrumentation=InstrumentationRegistry.getInstrumentation()
    private fun nodes(n:AccessibilityNodeInfo?=instrumentation.uiAutomation.rootInActiveWindow):List<AccessibilityNodeInfo> = if(n==null)emptyList() else listOf(n)+(0 until n.childCount).flatMap {nodes(n.getChild(it))}
    @Test fun manualFeedbackIsPaintedAboveSystemNavigation() {
        assumeTrue("Isolated UI only",Build.HARDWARE in listOf("ranchu","goldfish"))
        val text="网络暂时不可用，已保存的消息仍可查看"
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            scenario.onActivity {a->a.setContent {FactoryTheme("paper") {
                val snackbar=remember{SnackbarHostState()};LaunchedEffect(Unit){snackbar.showSnackbar(text,duration=SnackbarDuration.Indefinite)}
                Scaffold(contentWindowInsets=WindowInsets.safeDrawing.only(WindowInsetsSides.Top+WindowInsetsSides.Horizontal),snackbarHost={FactoryFeedbackHost(snackbar,true)}) {padding->Box(Modifier.fillMaxSize().padding(padding))}
            }}}
            var found:AccessibilityNodeInfo?=null
            repeat(50){if(found==null){Thread.sleep(100);found=nodes().firstOrNull {it.text?.toString()==text}}}
            assertNotNull(found);Thread.sleep(650)
            val rect=Rect();nodes().first {it.text?.toString()==text}.getBoundsInScreen(rect)
            val image=instrumentation.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
            var nav=0;scenario.onActivity {a->nav=a.window.decorView.rootWindowInsets.getInsets(PlatformInsets.Type.navigationBars()).bottom}
            assertTrue("Text must have a real layout",rect.width()>100 && rect.height()>20)
            assertTrue("Text is above system navigation",rect.bottom<=image.height-nav)
            var painted=0
            for(y in rect.top.coerceAtLeast(0) until rect.bottom.coerceAtMost(image.height))for(x in rect.left.coerceAtLeast(0) until rect.right.coerceAtMost(image.width)) {
                val p=image.getPixel(x,y);if(Color.red(p)>160 && Color.green(p)>160 && Color.blue(p)>160)painted++
            }
            assertTrue("Text must be painted, not just accessible",painted>60)
            val dir=File(instrumentation.targetContext.filesDir,"calendar-qa").apply{mkdirs()}
            File(dir,"manual-feedback-safe.png").outputStream().use{image.compress(Bitmap.CompressFormat.PNG,100,it)}
        }
    }
}
