package cn.oxfactory.mobile.preview

import android.graphics.Bitmap
import android.graphics.Color
import android.os.Bundle
import android.view.accessibility.AccessibilityNodeInfo
import androidx.core.content.FileProvider
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class InlineImagesTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private val context get()=inst.targetContext
    private fun isolated(){check(android.os.Build.HARDWARE in listOf("ranchu","goldfish")) {"Owned emulator only"}}
    private fun nodes():List<AccessibilityNodeInfo> {
        val result=mutableListOf<AccessibilityNodeInfo>()
        fun visit(n:AccessibilityNodeInfo?){if(n==null)return;result.add(n);for(i in 0 until n.childCount)visit(n.getChild(i))}
        val root=inst.uiAutomation.rootInActiveWindow;root?.refresh();visit(root);return result
    }
    private fun find(label:String)=nodes().firstOrNull {it.text?.toString()==label||it.contentDescription?.toString()==label}
    private fun waitFor(label:String,check:()->Boolean){val end=System.currentTimeMillis()+16000;while(System.currentTimeMillis()<end){if(check())return;Thread.sleep(120)};throw AssertionError(label)}
    private fun click(label:String){waitFor("Missing $label"){find(label)!=null};var n=find(label);while(n!=null&&!n.isClickable)n=n.parent;assertTrue(n?.performAction(AccessibilityNodeInfo.ACTION_CLICK)==true);Thread.sleep(250)}
    private fun evidence(name:String)=File(context.filesDir,"qa-inline-images/$name").apply {parentFile!!.mkdirs()}
    private fun screenshot(name:String){inst.uiAutomation.takeScreenshot()?.let {b->evidence("$name.png").outputStream().use {b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()}}
    private fun createImage(file:File,width:Int=600,height:Int=900) {
        file.parentFile!!.mkdirs();val b=Bitmap.createBitmap(width,height,Bitmap.Config.ARGB_8888)
        val canvas=android.graphics.Canvas(b);canvas.drawColor(Color.rgb(244,206,76))
        val paint=android.graphics.Paint().apply {color=Color.rgb(48,94,130)}
        canvas.drawRect(0f,height*.55f,width.toFloat(),height.toFloat(),paint)
        paint.color=Color.WHITE;canvas.drawCircle(width*.5f,height*.3f,width*.2f,paint)
        file.outputStream().use {b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()
    }
    @Test fun selectedImageUploadsBeforeSendAndRendersInlineAndInApp()=runBlocking {
        isolated();val input=File(context.filesDir,"qa-inline-image-input.json");check(input.isFile)
        val config=JSONObject(input.readText());input.delete();val origin=java.net.URI(config.str("origin"))
        check(config.optBoolean("fixture")&&origin.host==HOME_LAN_HOST&&origin.port in 28790..28799&&config.str("worker")=="qa-image-network-only")
        val repo=(context.applicationContext as OxApplication).repository;val source=File(context.filesDir,"received/qa-inline-${UUID.randomUUID()}.png")
        var local:LocalAttachment?=null
        try {ActivityScenario.launch(AppActivity::class.java).use {scenario->
            repo.login(origin.toString(),config.str("code")).join();config.remove("code")
            withTimeout(20000){repo.state.first {it.authenticated&&it.devices.any {d->d.id==config.str("device")&&d.online}}}
            repo.selectDevice(config.str("device"));val worker=config.str("worker");repo.openWorker(worker)
            createImage(source);val uri=FileProvider.getUriForFile(context,"${context.packageName}.files",source)
            local=repo.importImage(worker,uri)
            assertTrue(repo.state.value.imageUploads.any {it.file.id==local!!.id&&it.phase=="uploading"})
            assertTrue("Selection is not sending a message",repo.state.value.deliveries.isEmpty())
            waitFor("Selected thumbnail not painted"){find("查看图片")!=null};screenshot("selected-uploading")
            scenario.moveToState(Lifecycle.State.CREATED)
            withTimeout(40000){repo.state.first {it.imageUploads.any {u->u.file.id==local!!.id&&u.ready}}}
            assertTrue(repo.state.value.deliveries.isEmpty());scenario.moveToState(Lifecycle.State.RESUMED);scenario.recreate()
            waitFor("Uploaded draft did not survive recreation"){find("已上传")!=null&&find("查看图片")!=null}
            val removed=repo.importImage(worker,uri);repo.removeAttachment(worker,removed.id);delay(1200)
            assertEquals(listOf(local!!.id),repo.attachments(worker).map {it.id})
            assertEquals("removed",repo.state.value.imageUploads.find {it.file.id==removed.id}!!.phase)
            File(removed.path).delete()
            val editor=nodes().first {it.isEditable};assertTrue(editor.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,
                Bundle().apply {putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,"图片内联走查")}))
            click("发送")
            waitFor("Pending/sent image missing"){find("查看图片")!=null}
            assertFalse(nodes().any {it.text?.toString()=="1 张图片"||it.text?.toString()=="1张图片"})
            withTimeout(40000){repo.state.first {it.deliveries.any {d->d.phase=="delivered"}}}
            waitFor("Inline image after send missing"){find("查看图片")!=null};screenshot("sent-inline")
            click("查看图片");waitFor("In-app viewer not shown"){find("图片预览")!=null&&find("关闭图片")!=null};screenshot("in-app-viewer")
            assertEquals("Viewer must stay in our app",context.packageName,inst.uiAutomation.rootInActiveWindow.packageName.toString())
            val rect=android.graphics.Rect();find("图片预览")!!.getBoundsInScreen(rect)
            fun tap(){val at=android.os.SystemClock.uptimeMillis();listOf(android.view.MotionEvent.ACTION_DOWN,android.view.MotionEvent.ACTION_UP).forEachIndexed {i,action->
                val event=android.view.MotionEvent.obtain(at,at+i*30,action,rect.exactCenterX(),rect.exactCenterY(),0)
                inst.uiAutomation.injectInputEvent(event,true);event.recycle()
            }}
            tap();Thread.sleep(80);tap();Thread.sleep(300);screenshot("viewer-double-tap")
            click("关闭图片")
            val d=repo.state.value.deliveries.single();val a=JSONObject(d.result).obj("request").arr("attachments").getJSONObject(0)
            val own=repo.readImage(worker,a.str("id"));assertEquals(imageSha256(source),imageSha256(own.first))
            repo.closeWorker();repo.clearCache().join()
            val preview=repo.readImagePreview(worker,a,config.str("device"))
            assertTrue(preview.first.length()<=163840);assertEquals("image/webp",preview.second)
            assertTrue(DecodedImages.decode(preview.first,768).height<=768)
            assertEquals(preview.first,repo.readImagePreview(worker,a,config.str("device")).first)
            // One explicit original fetch only after the user's cache clear.
            val read=repo.readImage(worker,a.str("id"));assertEquals(imageSha256(source),imageSha256(read.first))
            delay(1000) // allow authenticated final-chunk ACK to finish
            evidence("result.json").writeText(json("fixture" to true,"preuploadBeforeSend" to true,"backgroundUpload" to true,
                "activityRecreated" to true,"localCacheBeforeClear" to true,"remotePreviewBytes" to preview.first.length(),
                "removedDraftNotResurrected" to true,"inAppViewer" to true,"physicalPhoneTouched" to false).toString())
        }} finally {
            repo.logout().join();assertFalse(repo.state.value.authenticated);source.delete();local?.let {File(it.path).delete()}
        }
    }
    @Test fun boundedDecoderAndUploadPersistenceAreScoped() {
        isolated();val file=File(context.cacheDir,"qa-inline-decode-${UUID.randomUUID()}.png")
        val name="qa-inline-${UUID.randomUUID()}.db"
        try {
            createImage(file,2048,3072);val bitmap=DecodedImages.decode(file,768)
            assertTrue(bitmap.width<=768&&bitmap.height<=768);assertTrue(bitmap.allocationByteCount<=768*768*4)
            val u=ImageUpload("one","pc","worker",LocalAttachment("uuid","x.png","image/png",file.length(),file.path),"session",sent=42)
            LocalStore(context,name).use {it.imageUpload(u)}
            LocalStore(context,name).use {db->
                assertEquals(u,db.imageUpload(u.key));assertTrue(db.imageUploads("other").isEmpty())
                db.clearMessages("one",emptyList());assertEquals(u,db.imageUpload(u.key))
                assertNotEquals(u.key,u.copy(device="another").key);assertNotEquals(u.key,u.copy(worker="another").key)
            }
            assertEquals("上传中",imageUploadLabel(u));assertEquals("重试上传",imageUploadLabel(u.copy(phase="paused")))
        }finally{file.delete();context.deleteDatabase(name)}
    }
    @Test fun versionTwoDatabaseMigratesWithoutLosingDrafts() {
        isolated();val name="qa-inline-migrate-${UUID.randomUUID()}.db"
        try {
            LocalStore(context,name).use {db->db.put("draft:fixture","retain draft");db.writableDatabase.execSQL("DROP TABLE image_uploads");db.writableDatabase.version=2}
            LocalStore(context,name).use {db->
                assertEquals("retain draft",db.get("draft:fixture"));assertTrue(db.imageUploads("one").isEmpty())
                assertEquals(3,db.writableDatabase.version)
            }
        }finally{context.deleteDatabase(name)}
    }
}
