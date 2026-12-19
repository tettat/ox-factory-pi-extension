package cn.oxfactory.mobile.preview

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.delay
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** Opt-in live read only. No talk/task/read.mark; logs out exactly its own session. */
@RunWith(AndroidJUnit4::class)
class ReadOnlyHubTest {
    @Test fun realDirectoryDetailAndEncryptedSession()=runBlocking {
        val context=InstrumentationRegistry.getInstrumentation().targetContext
        val input=File(context.filesDir,"qa-readonly-login.json")
        check(input.exists()) {"Private opt-in QA input required"}
        val config=JSONObject(input.readText());input.delete()
        val vault=SessionVault(context);val api=HubApi(config.str("origin"),vault)
        var loggedIn=false
        try {
            val me=api.login(config.str("code"));loggedIn=true;config.remove("code")
            val state=api.request("/api/state")
            val device=state.arr("devices").objects().map(HubDevice::from).first {it.id==config.str("device")}
            assertTrue(device.online);assertTrue(device.workers.isNotEmpty())
            val restored=HubApi(api.origin,vault).me();assertEquals(me.str("id"),restored.str("id"))
            val detail=api.command(device.id,"worker.detail",json("worker" to "元太","preview" to true),background=true)
            val entries=detailEntries(detail,preview=true)
            assertTrue(conversationEntries(entries).isNotEmpty());assertTrue(conversationEntries(entries).none {it.kind=="mail"})
            assertEquals(entries.count {it.kind=="mail"},mailboxEntries(entries,"元太","元太","all").size)
            assertTrue(File(context.noBackupFilesDir,"hub-session.bin").length()>28)
            var verifiedAvatars=0;var shownAvatars=0;var sameSessionAfterReconnect=false
            var usageFetchMs=0L;var usageCacheMs=0L;var backgroundPreviews=0
            if(config.optBoolean("requireAvatars")) {
                assertTrue(device.supports("avatar-thumbnails-v1"))
                val workers=device.workers.filter {validAvatarHash(it.avatar)}.sortedByDescending {it.activity}.take(8)
                assertEquals(8,workers.size)
                val result=api.command(device.id,"avatars.read",json("workers" to org.json.JSONArray(workers.map {it.id})))
                val assets=result.arr("avatars").objects();assertEquals(workers.size,assets.size)
                for(asset in assets) {
                    val bytes=android.util.Base64.decode(asset.str("data"),android.util.Base64.DEFAULT)
                    assertTrue(bytes.size<=16384);assertEquals("image/webp",asset.str("mimeType"))
                    val hash=java.security.MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") {"%02x".format(it)}
                    assertEquals(hash,asset.str("hash"));assertEquals(hash,workers.first {it.id==asset.str("worker")}.avatar)
                    val image=android.graphics.BitmapFactory.decodeByteArray(bytes,0,bytes.size)
                    assertNotNull(image);assertTrue(image.width in 1..96 && image.height in 1..96);image.recycle()
                }
                verifiedAvatars=assets.size
                // The real Repository now restores this existing session without a password,
                // fetches its own thumbnails, persists them, and renders the real employee list.
                // Never open a real employee conversation here: that would mark it read.
                ActivityScenario.launch(AppActivity::class.java).use {
                    val repo=(context.applicationContext as OxApplication).repository
                    repo.login(api.origin,"").join()
                    assertTrue(repo.state.value.authenticated);assertEquals(me.str("id"),repo.state.value.sessionId)
                    sameSessionAfterReconnect=true;repo.selectDevice(device.id)
                    val deadline=System.currentTimeMillis()+65000
                    while(repo.state.value.avatarFiles.isEmpty() && System.currentTimeMillis()<deadline)delay(200)
                    shownAvatars=repo.state.value.avatarFiles.size;assertTrue("Real repository did not fetch employee portraits",shownAvatars>0)
                    fun hasPortrait(n:android.view.accessibility.AccessibilityNodeInfo?):Boolean = n!=null && (n.contentDescription?.toString()?.endsWith("的头像")==true || (0 until n.childCount).any {hasPortrait(n.getChild(it))})
                    val paintDeadline=System.currentTimeMillis()+8000
                    while(!hasPortrait(InstrumentationRegistry.getInstrumentation().uiAutomation.rootInActiveWindow) && System.currentTimeMillis()<paintDeadline)delay(200)
                    assertTrue("No real employee portrait was rendered",hasPortrait(InstrumentationRegistry.getInstrumentation().uiAutomation.rootInActiveWindow))
                    InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()?.let {bitmap->
                        File(context.filesDir,"qa-ui/real-workers-avatars.png").apply {parentFile!!.mkdirs()}.outputStream().use {out->bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG,100,out)};bitmap.recycle()
                    }
                    if(config.optBoolean("requireUsageAndPrefetch")) {
                        val before=System.currentTimeMillis();repo.usage(7).join();usageFetchMs=System.currentTimeMillis()-before
                        assertEquals("Real 7-day trend must be present",7,repo.state.value.usage?.obj("trend")?.arr("days")?.length())
                        val content=repo.state.value.usage.toString();val cached=System.currentTimeMillis();repo.usage(7).join();usageCacheMs=System.currentTimeMillis()-cached
                        assertEquals(content,repo.state.value.usage.toString());assertTrue("Reopening usage should use local cache",usageCacheMs<1000)
                        // No conversation is opened: background prefetch must not mark read.
                        repo.visible(false);val backgroundAt=System.currentTimeMillis();val store=LocalStore(context)
                        val end=backgroundAt+105000
                        while(backgroundPreviews==0 && System.currentTimeMillis()<end) {
                            delay(500)
                            backgroundPreviews=device.workers.count {w->
                                val key=conversationScope(repo.state.value.account,device.id,w.id)
                                val record=runCatching {PreviewRecord.from(JSONObject(store.get("preview-state:$key")))}.getOrNull()
                                record!=null && record.fetchedAt>=backgroundAt && store.entries(key).isNotEmpty()
                            }
                        }
                        assertTrue("No read-only message preview reached persistent cache in background",backgroundPreviews>0)
                    }
                }
            }
            File(context.filesDir,"qa-readonly-summary.json").writeText(json("realWorkerCount" to device.workers.size,"conversationEntries" to conversationEntries(entries).size,
                "mailEntries" to entries.count {it.kind=="mail"},"encryptedSessionRestored" to true,"verifiedAvatars" to verifiedAvatars,"repositoryAvatarFiles" to shownAvatars,
                "sameSessionAfterPasswordlessConnect" to sameSessionAfterReconnect,"usageFetchMs" to usageFetchMs,"usageCacheMs" to usageCacheMs,
                "backgroundPreviews" to backgroundPreviews,"modelMessagesSent" to 0,"readMarksSent" to 0).toString())
        } finally {config.remove("code");if(loggedIn)api.logout()}
    }
}
