package cn.oxfactory.mobile.preview

import android.content.ClipboardManager
import android.accessibilityservice.AccessibilityServiceInfo
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Build
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class UserTextSelectionUiTest {
    private val instrumentation=InstrumentationRegistry.getInstrumentation()
    private fun nodes(n:AccessibilityNodeInfo?=instrumentation.uiAutomation.rootInActiveWindow):List<AccessibilityNodeInfo> = if(n==null)emptyList() else listOf(n)+(0 until n.childCount).flatMap {nodes(n.getChild(it))}
    @Test fun ownMessageLongPressOpensNativeSelectionAndCopies() {
        assumeTrue("UI driver is emulator-only",Build.HARDWARE in listOf("ranchu","goldfish"))
        instrumentation.uiAutomation.serviceInfo=instrumentation.uiAutomation.serviceInfo.apply {flags=flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS}
        val text="牛马工厂消息选择测试 Select this message\n只复制选中的部分，不影响发送内容。"
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            scenario.onActivity {a->a.setContent {FactoryTheme("paper") {Column(Modifier.fillMaxSize().padding(32.dp)){Spacer(Modifier.height(100.dp));ChatBodyText(text,ChatFont.SYSTEM)}}}}
            var node:AccessibilityNodeInfo?=null
            repeat(40){if(node==null){Thread.sleep(100);node=nodes().firstOrNull {it.text?.contains("牛马工厂消息选择测试")==true}}}
            assertNotNull("Own message rendered",node);val rect=Rect();node!!.getBoundsInScreen(rect);assertTrue(rect.width()>0)
            val x=rect.left+rect.width()*.25f;val y=rect.top+20f;val start=SystemClock.uptimeMillis()
            fun event(action:Int,time:Long){val e=MotionEvent.obtain(start,time,action,x,y,0);e.source=InputDevice.SOURCE_TOUCHSCREEN;instrumentation.uiAutomation.injectInputEvent(e,true);e.recycle()}
            event(MotionEvent.ACTION_DOWN,start);Thread.sleep(850);event(MotionEvent.ACTION_UP,SystemClock.uptimeMillis());Thread.sleep(600)
            val all=instrumentation.uiAutomation.windows.flatMap {nodes(it.root)}+nodes()
            val dir=File(instrumentation.targetContext.filesDir,"calendar-qa").apply{mkdirs()}
            instrumentation.uiAutomation.takeScreenshot()?.let {image->File(dir,"user-selection.png").outputStream().use{image.compress(Bitmap.CompressFormat.PNG,100,it)}}
            val copy=all.firstOrNull {it.text?.toString() in listOf("Copy","COPY","复制") || it.contentDescription?.toString() in listOf("Copy","COPY","复制")}
            assertNotNull("Native selection Copy action; nodes="+all.mapNotNull {it.text?.toString()}.joinToString("|"),copy);assertTrue(copy!!.performAction(AccessibilityNodeInfo.ACTION_CLICK));Thread.sleep(250)
            var copied="";scenario.onActivity {a->copied=a.getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.text?.toString().orEmpty()}
            assertTrue("Selection copied",copied.isNotBlank());assertTrue(text.contains(copied));assertTrue("Partial selection, not only a copy-whole-message shortcut",copied.length<text.length)
        }
    }
}
