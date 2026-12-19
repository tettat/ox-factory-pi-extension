package cn.oxfactory.mobile.preview

import android.Manifest
import android.app.NotificationManager
import android.content.ContentUris
import android.content.ContentValues
import android.os.Build
import android.provider.CalendarContract
import android.provider.CalendarContract.Calendars as C
import android.graphics.Bitmap
import android.graphics.Rect
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.lifecycle.Lifecycle
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.FileInputStream
import java.net.HttpURLConnection
import java.net.URL

/** Real settings controls + authenticated transport + native background service.
 * Runtime OS grants are emulator setup, not human permission-prompt QA. */
@RunWith(AndroidJUnit4::class)
class CalendarNetworkTest {
    @Test fun pairedPcReadsAndCreatesWhileAppBackgroundedThenRevocationStopsIt() {
        assumeTrue("Disposable emulator only",Build.HARDWARE in listOf("ranchu","goldfish"))
        val inst=InstrumentationRegistry.getInstrumentation();val context=inst.targetContext
        val input=File(context.filesDir,"qa-device-tools-input.json")
        assumeTrue("Explicit isolated fixture required",input.exists())
        val c=JSONObject(input.readText());require(c.getBoolean("fixture")&&c.getString("origin")=="http://192.168.50.10:28793")
        val ui=inst.uiAutomation;ui.grantRuntimePermission(context.packageName,Manifest.permission.READ_CALENDAR);ui.grantRuntimePermission(context.packageName,Manifest.permission.WRITE_CALENDAR)
        if(Build.VERSION.SDK_INT>=33)ui.grantRuntimePermission(context.packageName,Manifest.permission.POST_NOTIFICATIONS)
        val app=context.applicationContext as OxApplication;val repo=app.repository;val tools=app.deviceTools
        fun waitFor(label:String,predicate:()->Boolean){val end=System.currentTimeMillis()+240000;while(System.currentTimeMillis()<end){if(predicate())return;Thread.sleep(300)};throw AssertionError(label)}
        fun nodes():List<AccessibilityNodeInfo>{val all=mutableListOf<AccessibilityNodeInfo>();fun visit(n:AccessibilityNodeInfo?){if(n==null)return;all+=n;for(i in 0 until n.childCount)visit(n.getChild(i))};visit(ui.rootInActiveWindow);return all}
        fun click(label:String){
            for(direction in listOf(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD,AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD))repeat(8){
                val ns=nodes();require(ns.firstOrNull()?.packageName?.toString()==context.packageName){"Unexpected foreground UI"}
                for(n in ns.filter {it.text?.toString()==label||it.contentDescription?.toString()==label}){
                    val rect=Rect();n.getBoundsInScreen(rect);if(!n.isVisibleToUser||rect.isEmpty)continue
                    var parent:AccessibilityNodeInfo?=n;while(parent!=null&&!parent.isClickable)parent=parent.parent
                    if(parent?.isEnabled==true&&parent.performAction(AccessibilityNodeInfo.ACTION_CLICK)){Thread.sleep(350);return}
                }
                ns.firstOrNull{it.isScrollable}?.performAction(direction);Thread.sleep(250)
            }
            throw AssertionError("Missing settings control: $label")
        }
        fun status():JSONObject {
            val conn=URL(c.getString("origin")+"/qa/status").openConnection() as HttpURLConnection
            try{conn.connectTimeout=5000;conn.readTimeout=5000;conn.setRequestProperty("x-qa-key",c.getString("qaKey"));val s=JSONObject(conn.inputStream.bufferedReader().use{it.readText()});assertEquals("Fixture PC operation failed","",s.optString("error"));return s}finally{conn.disconnect()}
        }
        val name=c.getString("calendarName");require(name.startsWith("ox-device-tools-"))
        val sync=C.CONTENT_URI.buildUpon().appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER,"true").appendQueryParameter(C.ACCOUNT_NAME,name).appendQueryParameter(C.ACCOUNT_TYPE,"LOCAL").build()
        var calendarId:Long?=null;var failure:Throwable?=null
        val proof=JSONObject().put("syntheticOnly",true).put("physicalPhoneTouched",false).put("permissionPromptTested",false)
        try{
            val uri=context.contentResolver.insert(sync,ContentValues().apply {
                put(C.ACCOUNT_NAME,name);put(C.ACCOUNT_TYPE,"LOCAL");put(C.NAME,name);put(C.CALENDAR_DISPLAY_NAME,name);put(C.CALENDAR_COLOR,0xff315a78.toInt())
                put(C.CALENDAR_ACCESS_LEVEL,C.CAL_ACCESS_OWNER);put(C.OWNER_ACCOUNT,name);put(C.VISIBLE,1);put(C.SYNC_EVENTS,1)
            })?:error("Synthetic calendar insert failed")
            calendarId=ContentUris.parseId(uri);assertTrue(calendarId>0)
            ActivityScenario.launch(AppActivity::class.java).use {scenario->
                runBlocking{repo.login(c.getString("origin"),c.getString("code")).join()}
                waitFor("Authenticated registration missing"){repo.state.value.authenticated&&tools.state.value.available}
                assertFalse(tools.state.value.grant.enabled)
                click("设置");click("手机工具");click("读取日程")
                waitFor("Calendar consent did not refresh choices"){tools.state.value.grant.read&&tools.state.value.calendars.any {it.name==name}}
                click("新增日程");waitFor("Write consent missing"){tools.state.value.grant.write}
                click(name);click("合成日历测试电脑")
                assertEquals(setOf(calendarId.toString()),tools.state.value.grant.calendars);assertEquals(setOf(c.getString("computer")),tools.state.value.grant.computers)
                click("允许电脑访问")
                waitFor("Explicit service connection missing"){tools.state.value.running}
                val notifications=context.getSystemService(NotificationManager::class.java)
                assertTrue(notifications.activeNotifications.any {n->n.id==50&&n.notification.actions?.any {a->a.title.toString()=="关闭"}==true})
                proof.put("visibleStopNotification",true)
                proof.put("authorizationControlsTested",true)
                ui.takeScreenshot()?.let {image->File(context.filesDir,"qa-device-tools-settings.png").outputStream().use{image.compress(Bitmap.CompressFormat.PNG,100,it)}}
                ui.executeShellCommand("input keyevent KEYCODE_HOME").use {p->FileInputStream(p.fileDescriptor).use{it.readBytes()}}
                waitFor("Activity did not enter background"){scenario.state!=Lifecycle.State.RESUMED}
                waitFor("PC read/create round trip did not finish"){status().optBoolean("done")}
                proof.put("backgroundRoundTrip",true)
                notifications.activeNotifications.first {n->n.id==50}.notification.actions.first {a->a.title.toString()=="关闭"}.actionIntent.send()
                waitFor("Remote grant not revoked"){status().optBoolean("revoked")}
                waitFor("Service notification remained"){notifications.activeNotifications.none {n->n.id==50}}
                proof.put("revoked",true)
                proof.put("notificationStopActionTested",true)
                runBlocking{repo.logout().join()};assertFalse(repo.state.value.authenticated)
                proof.put("normalLogout",true)
            }
        }catch(t:Throwable){failure=t;throw t}finally{
            inst.runOnMainSync {tools.disable()}
            try{calendarId?.let {id->context.contentResolver.delete(ContentUris.withAppendedId(sync,id),null,null)
                val left=context.contentResolver.query(C.CONTENT_URI,arrayOf(C._ID),C._ID+"=?",arrayOf(id.toString()),null)?.use{it.count}?:0
                assertEquals("Synthetic calendar cleanup",0,left);proof.put("syntheticCalendarRemoved",true)
            }}catch(t:Throwable){if(failure!=null)failure.addSuppressed(t) else {failure=t;throw t}}finally{
                input.delete();proof.put("passed",failure==null);File(context.filesDir,"qa-device-tools-result.json").writeText(proof.toString())
            }
        }
    }
}
