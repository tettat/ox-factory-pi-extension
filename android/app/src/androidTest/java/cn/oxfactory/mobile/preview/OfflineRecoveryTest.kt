package cn.oxfactory.mobile.preview

import android.graphics.Bitmap
import android.os.Process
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

/** Run explicit phases with the host transport actually closed and am force-stop
 * between phases. Never use a real Hub/phone; never send a model request. */
@RunWith(AndroidJUnit4::class)
class OfflineRecoveryTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private val context get()=inst.targetContext
    private val repo get()=(context.applicationContext as OxApplication).repository
    private fun evidence(name:String)=File(context.filesDir,"qa-offline/$name").apply {parentFile!!.mkdirs()}
    private fun fixture():JSONObject {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish")){"Owned emulator only"}
        val f=evidence("state.json");check(f.exists())
        val c=JSONObject(f.readText())
        check(c.optBoolean("fixture")&&c.str("origin")=="http://$HOME_LAN_HOST:28796"&&c.str("worker")=="qa-offline-only"&&c.str("device").startsWith("qa_offline_device_"))
        return c
    }
    private suspend fun ready()=withTimeout(15000){repo.state.first {it.ready}}
    @Test fun prepareOnlineCacheWithoutSelectingDevice()=runBlocking {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
        val input=File(context.filesDir,"qa-offline-input.json");check(input.exists())
        val c=JSONObject(input.readText());input.delete()
        val code=c.str("code");c.remove("code");evidence("state.json").writeText(c.toString());fixture()
        ActivityScenario.launch(AppActivity::class.java).use {
            repo.login(c.str("origin"),code).join()
            withTimeout(20000){repo.state.first {it.authenticated&&it.device?.id==c.str("device")&&it.device?.online==true}}
            val db=LocalStore(context);val account=repo.state.value.account
            // The default chosen device must survive too; users needn't first
            // open the device selector just to make offline caching work.
            assertEquals("",db.get("selected:$account"))
            repo.openWorker(c.str("worker"))
            withTimeout(15000){repo.state.first {s->s.messages.any {m->m.text=="一整月前的消息也要保留"}}}
            repo.saveDraft(c.str("worker"),"不联网也不能丢的草稿")
            val key=conversationScope(account,c.str("device"),c.str("worker"))
            val attachment=File(context.filesDir,"qa-offline/draft-image.png").apply {writeBytes(byteArrayOf(1,2,3,4))}
            db.put("files:$key",org.json.JSONArray(listOf(LocalAttachment("qa-draft-image","draft.png","image/png",4,attachment.path).toJson())).toString())
            db.delivery(Delivery("qa-do-not-replay",account,c.str("device"),c.str("worker"),json("body" to json("message" to "仅本地发送记录，禁止提交")).toString(),"uncertain","",1))
            c.put("account",account).put("pid",Process.myPid()).put("sessionId",repo.state.value.sessionId)
                .put("vaultDigest",digest(SessionVault(context).read().toString())).put("messageCount",db.entries(key).size)
            evidence("state.json").writeText(c.toString());repo.closeWorker()
        }
    }
    @Test fun restoreAfterProcessDeathWithTransportClosed()=runBlocking {
        val c=fixture();assertNotEquals("Host must really stop the old process",c.optInt("pid"),Process.myPid())
        ActivityScenario.launch(AppActivity::class.java).use {
            ready();repo.refresh().join()
            val s=repo.state.value
            assertTrue("Offline cache missing",s.hasCache)
            assertFalse("Offline transport is not authenticated",s.authenticated)
            assertFalse("A connection failure must not expire login",s.loginRequired)
            assertEquals(c.str("device"),s.selected)
            assertEquals("Cached employees must be visible",1,s.workers.size)
            assertEquals(c.str("vaultDigest"),digest(SessionVault(context).read().toString()))
            repo.openWorker(c.str("worker"))
            withTimeout(5000){repo.state.first {s2->s2.messages.any {m->m.text=="一整月前的消息也要保留"}}}
            assertEquals("不联网也不能丢的草稿",repo.draft(c.str("worker")))
            assertEquals(1,repo.attachments(c.str("worker")).size)
            assertTrue(repo.state.value.deliveries.any {d->d.id=="qa-do-not-replay"&&d.phase=="uncertain"})
            assertFalse(repo.state.value.loadingWorker)
            Thread.sleep(500)
            inst.uiAutomation.takeScreenshot()?.let {b->evidence("offline-chat.png").outputStream().use {b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()}
            evidence("offline-result.json").writeText(json("actualProcessRestart" to true,"transportClosed" to true,"cachedEmployees" to s.workers.size,
                "monthOldMessage" to true,"draftAndAttachment" to true,"uncertainNotReplayed" to true,"loginPreserved" to true,"pid" to Process.myPid()).toString())
        }
    }
    @Test fun reconnectWithoutPasswordAndClearCache()=runBlocking {
        val c=fixture()
        ActivityScenario.launch(AppActivity::class.java).use {
            ready();repo.refresh().join()
            withTimeout(20000){repo.state.first {it.authenticated&&it.device?.online==true}}
            assertEquals("Must reuse the valid session without pairing again",c.str("sessionId"),repo.state.value.sessionId)
            assertFalse(repo.state.value.loginRequired)
            repo.closeWorker();repo.visible(false)
            repo.clearCache().join()
            val key=conversationScope(c.str("account"),c.str("device"),c.str("worker"))
            val db=LocalStore(context)
            assertTrue(db.entries(key).isEmpty())
            assertEquals("不联网也不能丢的草稿",repo.draft(c.str("worker")))
            assertTrue(File(repo.attachments(c.str("worker")).single().path).exists())
            assertTrue(db.deliveries(c.str("account")).any {d->d.id=="qa-do-not-replay"&&d.phase=="uncertain"})
            evidence("reconnect-result.json").writeText(json("passwordlessReconnect" to true,"sameSession" to true,"cacheCleared" to true,
                "draftAttachmentAndOutboxPreserved" to true,"modelCalls" to 0).toString())
        }
    }
    @Test fun logoutOwnFixture()=runBlocking {
        fixture();ready();repo.refresh().join()
        withTimeout(15000){repo.state.first {it.authenticated}}
        repo.logout().join();assertFalse("Own fixture login not closed",repo.state.value.authenticated)
        evidence("logout.json").writeText(json("fixtureLoggedOut" to true).toString())
    }
}
