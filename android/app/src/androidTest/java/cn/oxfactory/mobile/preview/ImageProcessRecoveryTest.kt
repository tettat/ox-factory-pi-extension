package cn.oxfactory.mobile.preview

import android.app.ActivityManager
import android.content.Context
import android.os.Process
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

/** The host intentionally terminates the first method's process after a durable
 * checkpoint + a held server receipt. It is fault injection, not a green test. */
@RunWith(AndroidJUnit4::class)
class ImageProcessRecoveryTest {
    private val context get()=InstrumentationRegistry.getInstrumentation().targetContext
    private val repo get()=(context.applicationContext as OxApplication).repository
    private fun evidence(name:String)=File(context.filesDir,"qa-image-process/$name").apply {parentFile!!.mkdirs()}
    private fun guard(c:JSONObject) {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish")){"Owned emulator only"}
        check(c.optBoolean("fixture")&&c.str("origin")=="http://$HOME_LAN_HOST:28794"&&c.str("worker")=="qa-image-network-only")
        check(c.str("device").startsWith("qa_image_device_")&&c.str("fault") in listOf("hold-receipt","hold-business"))
    }
    private fun config()=JSONObject(evidence("state.json").readText()).also(::guard)
    @Suppress("DEPRECATION") private fun foregroundSending()=
        (context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).getRunningServices(30).any {it.service.className==DeliveryService::class.java.name&&it.foreground}
    @Test fun prepareTransferAndWaitForHostTermination()=runBlocking<Unit> {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
        val input=File(context.filesDir,"qa-image-process-input.json");check(input.exists())
        val c=JSONObject(input.readText());input.delete();guard(c)
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            repo.login(c.str("origin"),c.str("code")).join();c.remove("code")
            withTimeout(20000){repo.state.first {it.authenticated&&it.devices.any {d->d.id==c.str("device")&&d.online}}}
            repo.selectDevice(c.str("device"));val source=File(context.filesDir,"received/qa-process-source.png")
            writeFixturePng(source,MAX_IMAGE_BYTES)
            val expected=imageSha256(source);assertEquals("624a1b2fce8deb4a866ce0f6e8ac10f4cc627bcebd987b8b69d847629b776976",expected)
            val local=repo.importImage(c.str("worker"),FileProvider.getUriForFile(context,"${context.packageName}.files",source))
            assertTrue(repo.send(c.str("worker"),"仅隔离传输与进程恢复，不执行模型。"))
            val delivery=repo.state.value.deliveries.single()
            c.put("delivery",delivery.id).put("upload",local.id).put("outgoing",local.path).put("account",repo.state.value.account)
                .put("sessionId",repo.state.value.sessionId).put("pid",Process.myPid()).put("sha256",expected)
            evidence("state.json").writeText(c.toString())
            scenario.moveToState(Lifecycle.State.CREATED)
            val phase=if(c.str("fault")=="hold-business")"accepted" else "preparing"
            withTimeout(180000){repo.state.first {s->s.deliveries.any {it.id==delivery.id&&it.phase==phase&&JSONObject(it.result).obj("upload").optLong("sent")>=2L*1024*1024}}}
            withTimeout(5000){while(!foregroundSending())delay(50)}
            evidence("ready.json").writeText(json("fixture" to true,"pid" to Process.myPid(),"phase" to phase,"foregroundService" to true,
                "delivery" to delivery.id,"upload" to local.id,"bytes" to MAX_IMAGE_BYTES).toString())
            awaitCancellation() // Host proves held receipt and kills this exact owned app PID.
        }
    }
    @Test fun originalOperationRecoversWithoutAnotherSendAndCachesDownload()=runBlocking {
        val c=config();assertNotEquals(c.optInt("pid"),Process.myPid())
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            withTimeout(30000){repo.state.first {it.authenticated&&it.device?.online==true}}
            assertEquals(c.str("sessionId"),repo.state.value.sessionId)
            assertEquals(c.str("delivery"),repo.state.value.deliveries.single().id)
            var serviceObserved=false
            if(c.str("fault")=="hold-receipt") {
                withTimeout(8000){while(!foregroundSending())delay(50)};serviceObserved=true
                scenario.moveToState(Lifecycle.State.CREATED)
            }
            val before=System.currentTimeMillis()
            val done=withTimeout(180000){repo.state.first {s->s.deliveries.any {it.id==c.str("delivery")&&it.phase=="delivered"}}}.deliveries.single()
            assertEquals(c.str("upload"),org.json.JSONArray(done.files).getJSONObject(0).str("id"))
            val attachment=JSONObject(done.result).obj("request").arr("attachments").getJSONObject(0)
            assertEquals(MAX_IMAGE_BYTES,attachment.optLong("size"))
            // talk.send returns the public projection without SHA. Integrity is
            // checked against read.part metadata and independent expected bytes.
            scenario.moveToState(Lifecycle.State.RESUMED)
            // Simultaneous readers must share one network download, not overwrite
            // each other's .part file or consume 50 MiB twice from the relay.
            val downloads=withTimeout(180000){awaitAll(async{repo.readImage(c.str("worker"),attachment.str("id"))},async{repo.readImage(c.str("worker"),attachment.str("id"))})}
            assertEquals(downloads[0].first,downloads[1].first)
            assertEquals(c.str("sha256"),imageSha256(downloads.first().first));assertEquals("image/png",downloads.first().second)
            val legacyMigration=c.str("fault")=="hold-business"
            if(legacyMigration) {
                val cache=ImageCache(File(context.filesDir,"received/images-v1"))
                val legacy=cache.legacyFile(repo.state.value.account,c.str("device"),attachment.str("id"))
                downloads.first().first.copyTo(legacy,overwrite=false);cache.clear(repo.state.value.account)
                val migrated=repo.readImage(c.str("worker"),attachment.str("id"))
                assertFalse(legacy.exists());assertEquals(c.str("sha256"),imageSha256(migrated.first))
            }
            repo.saveDraft(c.str("worker"),"清图片缓存后也要保留的草稿")
            c.put("attachment",attachment.str("id")).put("cachedPath",downloads.first().first.path).put("resumedPid",Process.myPid())
            evidence("state.json").writeText(c.toString())
            evidence("recovered.json").writeText(json("fixture" to true,"fault" to c.str("fault"),"newPid" to Process.myPid(),"oldPid" to c.optInt("pid"),
                "sameOperation" to true,"sameUpload" to true,"sameSession" to true,"resumedForegroundService" to serviceObserved,
                "concurrentReadersSharedFile" to true,"legacyVerifiedMigration" to legacyMigration,
                "bytes" to MAX_IMAGE_BYTES,"sha256" to c.str("sha256"),"durationMs" to System.currentTimeMillis()-before).toString())
        }
    }
    @Test fun downloadedImageSurvivesOfflineProcessRestartAndClearsSafely()=runBlocking {
        val c=config();assertNotEquals(c.optInt("resumedPid"),Process.myPid())
        ActivityScenario.launch(AppActivity::class.java).use {
            withTimeout(15000){repo.state.first {it.ready}};repo.refresh().join()
            assertFalse(repo.state.value.authenticated);assertFalse(repo.state.value.loginRequired)
            val before=System.currentTimeMillis()
            val hit=withTimeout(15000){repo.readImage(c.str("worker"),c.str("attachment"))}
            val cacheMs=System.currentTimeMillis()-before
            assertEquals(c.str("sha256"),imageSha256(hit.first));assertEquals(MAX_IMAGE_BYTES,hit.first.length())
            assertTrue(runCatching {repo.readImage("different-worker",c.str("attachment"))}.isFailure)
            repo.clearCache().join();assertFalse(hit.first.exists())
            assertEquals("清图片缓存后也要保留的草稿",repo.draft(c.str("worker")))
            assertTrue(File(c.str("outgoing")).exists());assertEquals(c.str("delivery"),repo.state.value.deliveries.single().id)
            assertTrue(runCatching {repo.readImage(c.str("worker"),c.str("attachment"))}.exceptionOrNull()?.message?.contains("图片尚未保存")==true)
            evidence("offline.json").writeText(json("fixture" to true,"actualProcessRestart" to true,"offlineImageCache" to true,"cacheMs" to cacheMs,
                "bytes" to MAX_IMAGE_BYTES,"workerIsolation" to true,"clearPreservesDraftAndOutgoingAndDelivery" to true).toString())
        }
    }
    @Test fun logoutOnlyOwnFixture()=runBlocking {
        val c=config();withTimeout(15000){repo.state.first {it.ready}};repo.refresh().join()
        withTimeout(30000){repo.state.first {it.authenticated&&it.deliveries.none {d->d.pending}}}
        repo.logout().join();assertFalse(repo.state.value.authenticated)
        val source=File(context.filesDir,"received/qa-process-source.png");source.delete()
        val staged=File(c.str("outgoing"));require(staged.canonicalPath.startsWith(context.filesDir.canonicalPath+File.separator));staged.delete()
        evidence("logout.json").writeText(json("fixtureLoggedOut" to true).toString())
    }
}
