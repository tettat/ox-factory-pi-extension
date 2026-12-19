package cn.oxfactory.mobile.preview

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Rect
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class ImageViewerUiTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private fun find(label:String):AccessibilityNodeInfo? {
        fun visit(n:AccessibilityNodeInfo?):AccessibilityNodeInfo? {if(n==null)return null;if(n.contentDescription?.toString()==label)return n;for(i in 0 until n.childCount)visit(n.getChild(i))?.let {return it};return null}
        return visit(inst.uiAutomation.rootInActiveWindow)
    }
    private fun waitFor(label:String){val until=System.currentTimeMillis()+10000;while(System.currentTimeMillis()<until){if(find(label)!=null)return;Thread.sleep(100)};throw AssertionError(label)}
    private fun tap(x:Float,y:Float) {
        val at=SystemClock.uptimeMillis();val p=MotionEvent.PointerProperties().apply {id=0;toolType=MotionEvent.TOOL_TYPE_FINGER}
        val c=MotionEvent.PointerCoords().apply {this.x=x;this.y=y;pressure=1f;size=1f}
        for(a in listOf(MotionEvent.ACTION_DOWN,MotionEvent.ACTION_UP)) {
            val e=MotionEvent.obtain(at,SystemClock.uptimeMillis(),a,1,arrayOf(p),arrayOf(c),0,0,1f,1f,0,0,InputDevice.SOURCE_TOUCHSCREEN,0)
            try {assertTrue(inst.uiAutomation.injectInputEvent(e,true));Thread.sleep(55)}finally{e.recycle()}
        }
    }
    private fun paintedWhite(name:String):Int {
        val bitmap=checkNotNull(inst.uiAutomation.takeScreenshot());var count=0
        val output=File(inst.targetContext.filesDir,"qa-inline-gestures/$name.png").apply {parentFile!!.mkdirs()}
        output.outputStream().use {bitmap.compress(Bitmap.CompressFormat.PNG,100,it)}
        for(y in 200 until bitmap.height-150)for(x in 0 until bitmap.width) {
            val p=bitmap.getPixel(x,y);if(Color.red(p)>245&&Color.green(p)>245&&Color.blue(p)>245)count++
        };bitmap.recycle();return count
    }
    @Test fun doubleTapZoomPaintsAndViewerSurvivesSourceRowRemoval() {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
        val context=inst.targetContext;val repo=(context.applicationContext as OxApplication).repository;assertFalse(repo.state.value.authenticated)
        val file=File(context.cacheDir,"qa-viewer-${UUID.randomUUID()}.png")
        try {
            val bitmap=Bitmap.createBitmap(400,600,Bitmap.Config.ARGB_8888);val canvas=android.graphics.Canvas(bitmap);canvas.drawColor(Color.rgb(48,94,130))
            canvas.drawCircle(200f,300f,70f,android.graphics.Paint().apply {color=Color.WHITE})
            file.outputStream().use {bitmap.compress(Bitmap.CompressFormat.PNG,100,it)};bitmap.recycle()
            val show=mutableStateOf(true)
            ActivityScenario.launch(AppActivity::class.java).use {scenario->
                scenario.onActivity {a->a.setContent {FactoryTheme("paper") {ChatImageHost("") {
                    if(show.value)InlineChatImage(repo,HubUiState(),"qa-viewer",local=LocalAttachment("fixture","fixture.png","image/png",file.length(),file.path))
                }}}}
                waitFor("查看图片");var n=find("查看图片");while(n!=null&&!n.isClickable)n=n.parent;assertTrue(n?.performAction(AccessibilityNodeInfo.ACTION_CLICK)==true)
                waitFor("关闭图片");Thread.sleep(600);val before=paintedWhite("before-zoom")
                scenario.onActivity {show.value=false};Thread.sleep(300);waitFor("关闭图片")
                val rect=Rect();find("图片预览")!!.getBoundsInScreen(rect);tap(rect.exactCenterX(),rect.exactCenterY());Thread.sleep(70);tap(rect.exactCenterX(),rect.exactCenterY());Thread.sleep(400)
                val after=paintedWhite("after-zoom");assertTrue("Zoom must change actual painted pixels: $before -> $after",after>before*1.5)
                waitFor("关闭图片")
            }
        }finally {file.delete();DecodedImages.clear()}
    }
}
