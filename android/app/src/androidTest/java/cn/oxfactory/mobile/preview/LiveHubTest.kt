package cn.oxfactory.mobile.preview

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** Test APK only. Credentials come through run-as stdin into emulator app-private storage; never in an APK, argv or logs. */
@RunWith(AndroidJUnit4::class)
class LiveHubTest {
    @Test fun loginReadAndOneAuthorizedGentaMessage() = runBlocking {
        val context=InstrumentationRegistry.getInstrumentation().targetContext
        val app=context.applicationContext as OxApplication
        val input=File(context.filesDir,"qa-login.json")
        check(input.exists()) { "No private QA login supplied" }
        val config=JSONObject(input.readText()); input.delete()
        val repo=app.repository
        repo.login(config.str("origin"),config.str("code")).join()
        config.remove("code")
        val ready=withTimeout(45_000) {repo.state.first {it.authenticated && it.devices.any {d->d.id==config.str("device") && d.online}}}
        assertTrue(ready.devices.any {it.id==config.str("device") && it.online})
        repo.selectDevice(config.str("device"))
        val worker=repo.state.value.workers.first {it.id=="元太"}
        repo.openWorker(worker.id)
        withTimeout(100_000) {while(repo.state.value.messages.isEmpty() || repo.state.value.loadingWorker) delay(500)}
        assertTrue(repo.state.value.messages.isNotEmpty())
        repo.usage().join(); assertNotNull(repo.state.value.error,repo.state.value.usage?.obj("report"))
        repo.refresh().join()
        val guard=File(context.filesDir,"qa-send-once")
        if(!guard.exists()) {
            guard.writeText("attempted") // Do not repeat a real test message when a test runner retries.
            assertTrue(repo.send(worker.id,"Android 原生客户端验收：请只回复“安卓已收到”。无需修改文件。",mode="queue"))
            repo.closeWorker() // Leaving the chat must not cancel the operation.
        }
        withTimeout(110_000) {while(repo.state.value.deliveries.any {it.pending}) delay(500)}
        assertTrue(repo.state.value.deliveries.any {it.phase=="delivered"})
        val scope=conversationScope(repo.state.value.account,repo.state.value.selected,worker.id)
        assertTrue(LocalStore(context).entries(scope).isNotEmpty())
        assertTrue(File(context.noBackupFilesDir,"hub-session.bin").length()>28)
        val vault=SessionVault(context).read();assertTrue(vault.has(repo.state.value.endpoint))
    }
    @Test fun cacheMergeAndDraftIsolation() {
        val context=InstrumentationRegistry.getInstrumentation().targetContext; val db=LocalStore(context)
        val a=conversationScope("qa-only-a","device-a","same-name");val b=conversationScope("qa-only-a","device-b","same-name")
        db.merge(a,listOf(MessageEntry("qa","full",1,full=true)));db.merge(a,listOf(MessageEntry("qa","summary",1,full=false)))
        assertEquals("full",db.entries(a).single().text);assertTrue(db.entries(b).isEmpty())
        db.put("draft:$a","保留草稿");assertEquals("保留草稿",db.get("draft:$a"));assertEquals("",db.get("draft:$b"))
    }
    @Test fun imageImportStreams50MiBAndRejectsOneByteMore()=runBlocking {
        val context=InstrumentationRegistry.getInstrumentation().targetContext;val repo=(context.applicationContext as OxApplication).repository
        withTimeout(10_000) {repo.state.first {it.ready}}
        val file=File(context.filesDir,"received/qa-boundary.png").apply {parentFile!!.mkdirs()}
        val uri=androidx.core.content.FileProvider.getUriForFile(context,"${context.packageName}.files",file)
        val worker="qa-local-file-boundary"
        java.io.RandomAccessFile(file,"rw").use {it.setLength(50L*1024*1024)}
        val item=repo.importImage(worker,uri);assertEquals(50L*1024*1024,item.size)
        repo.removeAttachment(worker,item.id);File(item.path).delete()
        java.io.RandomAccessFile(file,"rw").use {it.setLength(50L*1024*1024+1)}
        assertTrue(runCatching {repo.importImage(worker,uri)}.exceptionOrNull() is IllegalArgumentException)
        file.delete(); Unit
    }
    @Test fun restoredSessionAndFinalReply()=runBlocking {
        val context=InstrumentationRegistry.getInstrumentation().targetContext;val repo=(context.applicationContext as OxApplication).repository
        val guard=File(context.filesDir,"qa-send-once");check(guard.exists())
        withTimeout(45_000) {repo.state.first {it.authenticated && it.device?.online==true}}
        repo.openWorker("元太")
        withTimeout(110_000) {repo.state.first {s->s.messages.any {m->!m.human && m.kind=="reply" && m.state in listOf("completed","done","succeeded") && m.time>=guard.lastModified()-120000 && m.text.contains("安卓已收到")}}}
        val s=repo.state.value
        File(context.filesDir,"qa-summary.json").writeText(json("sessionRestored" to s.authenticated,"realEmployeeCount" to s.workers.size,"finalGentaReply" to true,"deliveryRecorded" to s.deliveries.any {it.phase=="delivered"}).toString())
        Unit
    }
}
