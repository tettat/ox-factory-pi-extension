package cn.oxfactory.mobile.preview

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Color
import android.os.SystemClock
import android.text.Spanned
import android.text.style.ClickableSpan
import android.view.*
import android.webkit.WebView
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import io.noties.markwon.image.AsyncDrawableSpan
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.*
import java.net.*
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

/** Real production message card / taps, isolated app id and synthetic loopback site only. */
@RunWith(AndroidJUnit4::class)
class DocumentViewerUiTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private fun <T> main(f:()->T):T {var result:Result<T>?=null;inst.runOnMainSync {result=runCatching(f)};return result!!.getOrThrow()}
    private fun waitFor(label:String,condition:()->Boolean){val end=SystemClock.elapsedRealtime()+15000
        while(SystemClock.elapsedRealtime()<end){if(condition())return;Thread.sleep(90)};throw AssertionError(label)}
    private fun resumed():Activity?=main {ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED).lastOrNull()}
    private fun views(v:View):Sequence<View> = sequence { yield(v);if(v is ViewGroup)for(i in 0 until v.childCount)yieldAll(views(v.getChildAt(i))) }
    private fun tap(x:Float,y:Float,hold:Long=45){
        val t=SystemClock.uptimeMillis()
        fun act(which:Int,whenAt:Long){val e=MotionEvent.obtain(t,whenAt,which,x,y,0);e.source=InputDevice.SOURCE_TOUCHSCREEN;try{inst.sendPointerSync(e)}finally{e.recycle()}}
        act(MotionEvent.ACTION_DOWN,t);Thread.sleep(hold);act(MotionEvent.ACTION_UP,SystemClock.uptimeMillis())
    }
    private class Fixture:Closeable {
        private val socket=ServerSocket(0,4,InetAddress.getByName("127.0.0.1"))
        val base="http://127.0.0.1:"+socket.localPort
        val hits=CopyOnWriteArrayList<String>()
        private val png=ByteArrayOutputStream().also {out->Bitmap.createBitmap(90,60,Bitmap.Config.ARGB_8888).also{
            it.eraseColor(Color.rgb(14,224,187));it.compress(Bitmap.CompressFormat.PNG,100,out);it.recycle()}}.toByteArray()
        private val worker=thread(isDaemon=true){try{while(!socket.isClosed){socket.accept().use {conn->
            conn.soTimeout=4000;val read=conn.getInputStream().bufferedReader()
            val path=read.readLine()?.split(" ")?.getOrNull(1) ?: return@use
            while(!read.readLine().isNullOrEmpty()){}
            hits+=path;val img=path.startsWith("/img")
            val bytes=if(img)png else ("""<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>""" +
                (if(path=="/next")"Second" else "Fixture")+"<"+"""/title></head><body><a style="display:block;height:100vh;width:100%" href="/next">next</a></body></html>""").toByteArray()
            val header="HTTP/1.1 200 OK\r\nContent-Type: "+(if(img)"image/png" else "text/html; charset=utf-8")+"\r\nContent-Length: "+bytes.size+"\r\nConnection: close\r\n\r\n"
            conn.getOutputStream().use{it.write(header.toByteArray());it.write(bytes)}
        }}}catch(_:IOException){}}
        override fun close(){socket.close();worker.join(800)}
    }
    @Test fun messageLinksAndImageOpenInAppAndReturnToSameScroll(){
        check(inst.targetContext.packageName=="cn.oxfactory.mobile.viewerqa"){"Isolated viewer fixture only"}
        val repo=(inst.targetContext.applicationContext as OxApplication).repository
        check(!repo.state.value.authenticated)
        Fixture().use {server->
            val body="[查看网页]("+server.base+"/page)\n\n![]("+server.base+"/img?id=1)"
            val entry=MessageEntry("viewer-fixture",body,0L)
            val scenario=ActivityScenario.launch(AppActivity::class.java)
            try{
                lateinit var chat:AppActivity;lateinit var scroll:LazyListState
                scenario.onActivity {a->chat=a;a.setContent{FactoryTheme("paper"){scroll=rememberLazyListState(7)
                    LazyColumn(Modifier.fillMaxSize().safeDrawingPadding(),state=scroll){
                        items(7){Text("前文",Modifier.height(180.dp))};item{MessageCard(repo,HubUiState(),"fixture",entry,{}){}}
                        item {Spacer(Modifier.height(900.dp))}
                    }
                }}}
                fun md()=views(chat.window.decorView).filterIsInstance<MarkdownTextView>().firstOrNull()
                waitFor("rendered links"){main{val s=md()?.text as? Spanned;s!=null&&s.getSpans(0,s.length,AsyncDrawableSpan::class.java).isNotEmpty()}}
                val original=main{md()!!}
                fun pos(image:Boolean):Pair<Float,Float> = main{
                    val v=md()!!;val s=v.text as Spanned
                    val span=if(image)s.getSpans(0,s.length,AsyncDrawableSpan::class.java).first() else
                        s.getSpans(0,s.length,ClickableSpan::class.java).first {s.getSpanStart(it)==0}
                    val start=s.getSpanStart(span);val end=s.getSpanEnd(span);val l=v.layout
                    val left=l.getPrimaryHorizontal(start);val width=if(image)(span as AsyncDrawableSpan).drawable.bounds.width().toFloat() else l.getPrimaryHorizontal(end)-left
                    val line=l.getLineForOffset(start);val screen=IntArray(2);v.getLocationOnScreen(screen)
                    (screen[0]+v.totalPaddingLeft+left+width*.83f) to (screen[1]+v.totalPaddingTop+(l.getLineTop(line)+l.getLineBottom(line))*.5f)
                }
                val link=pos(false);tap(link.first,link.second)
                waitFor("internal web viewer"){resumed() is DocumentViewerActivity && server.hits.contains("/page")}
                fun web():WebView?= (resumed() as? DocumentViewerActivity)?.let{a->main{views(a.window.decorView).filterIsInstance<WebView>().firstOrNull()}}
                waitFor("HTML drawn"){web()?.let{v->main{v.title=="Fixture" && v.progress==100}}==true}
                // Tap the actual text in CSS viewport coordinates. Guessing at a
                // fraction of the WebView can hit a blank area on older WebViews.
                val wv=web()!!
                val latch=java.util.concurrent.CountDownLatch(1);var fractions=doubleArrayOf()
                main {wv.evaluateJavascript("(()=>{const r=document.createRange();r.selectNodeContents(document.querySelector('a'));const b=r.getBoundingClientRect();return [(b.x+b.width/2)/innerWidth,(b.y+b.height/2)/innerHeight]})()"){v->
                    val xy=org.json.JSONArray(v);fractions=doubleArrayOf(xy.getDouble(0),xy.getDouble(1));latch.countDown()}}
                assertTrue(latch.await(3,java.util.concurrent.TimeUnit.SECONDS))
                val point=main {val xy=IntArray(2);wv.getLocationOnScreen(xy);(xy[0]+wv.width*fractions[0]).toFloat() to (xy[1]+wv.height*fractions[1]).toFloat()}
                tap(point.first,point.second)
                try{waitFor("web history"){web()?.let{v->main{v.title=="Second"&&v.canGoBack()}}==true}}
                catch(e:AssertionError){
                    val w=web()
                    if(w!=null)inst.uiAutomation.takeScreenshot()?.let{bmp->
                        File(inst.targetContext.filesDir,"viewer-fixture.png").outputStream().use{bmp.compress(Bitmap.CompressFormat.PNG,100,it)};bmp.recycle()}
                    throw AssertionError("fixture hits="+server.hits+" view="+main{listOf(w?.width,w?.height,w?.title,w?.canGoBack())}+" tap="+point,e)
                }
                inst.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK);waitFor("back within page"){web()?.let{v->main{v.title=="Fixture"}}==true}
                inst.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK);waitFor("chat restored"){resumed()===chat && main{chat.hasWindowFocus()}}
                inst.uiAutomation.waitForIdle(350,4000)
                assertTrue(main{original===md()&&scroll.firstVisibleItemIndex==7})
                assertFalse("Loopback image must not auto-fetch on rendering",server.hits.any{it.startsWith("/img")})
                val before=main{val v=md()!!;listOf(v.hasSelection(),v.selectionStart,v.selectionEnd)}
                val image=pos(true);tap(image.first,image.second)
                try{waitFor("image fetched on explicit tap"){resumed() is DocumentViewerActivity && server.hits.contains("/img?id=1")}}
                catch(e:AssertionError){
                    val a=resumed();val info=main{val v=md()!!;val s=v.text as Spanned;val im=s.getSpans(0,s.length,AsyncDrawableSpan::class.java).first()
                        val start=s.getSpanStart(im);val end=s.getSpanEnd(im);val l=v.layout;val line=l.getLineForOffset(start);val loc=IntArray(2);v.getLocationOnScreen(loc)
                        listOf(a?.javaClass?.simpleName,v.hasSelection(),v.selectionStart,v.selectionEnd,start,end,line,l.getLineLeft(line),l.getLineRight(line),im.drawable.bounds,l.getPrimaryHorizontal(start),l.getPrimaryHorizontal(end),loc.toList(),image,s.getSpans(start,end,ClickableSpan::class.java).size,im.drawable.destination)}
                    if(a===chat || a is DocumentViewerActivity)inst.uiAutomation.takeScreenshot()?.let{bmp->
                        File(inst.targetContext.filesDir,"viewer-fixture-image.png").outputStream().use{bmp.compress(Bitmap.CompressFormat.PNG,100,it)};bmp.recycle()}
                    throw AssertionError("fixture image: "+info+" before="+before+" hits="+server.hits,e)
                }
                waitFor("decoded image actually painted on screen"){
                    inst.uiAutomation.takeScreenshot()?.let{shot->try{val color=shot.getPixel(shot.width/2,shot.height/2)
                        Color.green(color)>180 && Color.blue(color)>140 && Color.red(color)<55}finally{shot.recycle()}}==true
                }
                inst.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK);waitFor("image returned to chat"){resumed()===chat&&main{chat.hasWindowFocus()}}
                waitFor("thumbnail painted in original message after viewing"){main {
                    val s=md()?.text as? Spanned
                    val bmp=s?.getSpans(0,s.length,AsyncDrawableSpan::class.java)?.firstOrNull()?.drawable?.result as? android.graphics.drawable.BitmapDrawable
                    bmp!=null && Color.green(bmp.bitmap.getPixel(0,0))>180
                }}
                assertTrue(main{original===md()&&scroll.firstVisibleItemIndex==7})
                tap(link.first,link.second,ViewConfiguration.getLongPressTimeout()+200L);Thread.sleep(200)
                assertSame("long press selects, never navigates",chat,resumed())
            }finally{scenario.close()}
        }
    }
}
