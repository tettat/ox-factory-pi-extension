package cn.oxfactory.mobile.preview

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
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import okhttp3.Call
import okhttp3.EventListener
import okhttp3.OkHttpClient

/** Never run implicitly: the owned host controls an actual disposable relay.
 * This is Activity background/transport recovery, not Doze or OEM acceptance. */
@RunWith(AndroidJUnit4::class)
class BackgroundLifecycleTest {
    private val context get()=InstrumentationRegistry.getInstrumentation().targetContext
    private val repo get()=(context.applicationContext as OxApplication).repository
    private fun evidence(name:String)=File(context.filesDir,"qa-background/$name").apply {parentFile!!.mkdirs()}
    private suspend fun until(timeout:Long=20000,predicate:()->Boolean) {withTimeout(timeout){while(!predicate())delay(150)}}
    @Test fun pausedActivityPrefetchesFinalMessagesAndResumesAfterTransportFailure()=runBlocking {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish")){"Owned emulator only"}
        val input=File(context.filesDir,"qa-background-input.json");check(input.exists())
        val c=JSONObject(input.readText());input.delete()
        check(c.optBoolean("fixture")&&c.str("origin")=="http://$HOME_LAN_HOST:28797"&&c.str("device").startsWith("qa_background_device_"))
        val workers=c.arr("workers").let {a->(0 until a.length()).map {a.getString(it)}}
        check(workers==listOf("qa-background-follow","qa-background-muted"))
        var loggedIn=false
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            try {
                repo.login(c.str("origin"),c.str("code")).join();c.remove("code");loggedIn=repo.state.value.authenticated
                withTimeout(20000){repo.state.first {it.authenticated&&it.device?.id==c.str("device")&&it.device?.online==true}}
                loggedIn=true;val account=repo.state.value.account;val session=repo.state.value.sessionId;val db=LocalStore(context)
                // Test-only observation of the identical client/pool/policy. No
                // product hook, retry, credential or timeout behavior changes.
                val failures=CopyOnWriteArrayList<JSONObject>()
                val apiField=HubRepository::class.java.getDeclaredField("api").apply {isAccessible=true}
                val api=apiField.get(repo) as HubApi
                val clientField=HubApi::class.java.getDeclaredField("client").apply {isAccessible=true}
                val client=clientField.get(api) as OkHttpClient
                clientField.set(api,client.newBuilder().eventListener(object:EventListener(){
                    override fun callFailed(call:Call,ioe:IOException) {
                        val path=call.request().url.encodedPath.replace(Regex("/api/commands/[^/]+$"),"/api/commands/:id")
                        failures.add(json("path" to path,"method" to call.request().method,"at" to System.currentTimeMillis(),
                            "type" to ioe.javaClass.simpleName,"message" to ioe.message))
                        evidence("transport.json").writeText(json("fixture" to true,"failures" to org.json.JSONArray(failures.toList())).toString())
                    }
                }).build())
                fun entries(worker:String)=db.entries(conversationScope(account,c.str("device"),worker))
                assertEquals("",repo.state.value.activeWorker)
                until(45000){entries(workers[0]).any {it.state=="running"&&it.text=="正在处理的实时文本"}}
                scenario.moveToState(Lifecycle.State.CREATED)
                assertEquals(Lifecycle.State.CREATED,scenario.state)
                val backgroundAt=System.currentTimeMillis()
                evidence("background-ready.json").writeText(json("fixture" to true,"actualActivityStopped" to true,"noConversationOpened" to true).toString())
                until(165000){
                    if(c.optBoolean("stopAfterTransportFailure")&&failures.any {it.str("path")=="/api/state"})throw AssertionError("Diagnostic captured state transport failure; not a green acceptance test")
                    workers.all {w->entries(w).any {it.state=="completed"&&it.text=="完整完成结果"}}
                }
                val prefetchMs=System.currentTimeMillis()-backgroundAt
                assertEquals(Lifecycle.State.CREATED,scenario.state)
                workers.forEach {w->assertEquals(1,entries(w).count {it.jobId=="$w-job"});assertTrue(entries(w).single().full)}
                assertEquals("",repo.state.value.activeWorker)
                assertEquals(0,repo.state.value.workers.first {it.id==workers[1]}.unread)
                evidence("prefetched.json").writeText(json("fixture" to true,"actualActivityStopped" to true,"twoFinalRepliesPersisted" to true,
                    "oneMessagePerJob" to true,"noConversationOpened" to true,"mutedStillNotUnread" to true,"durationMs" to prefetchMs).toString())
                until {evidence("offline-confirmed").exists()}
                delay(35000) // At least one normal background polling interval, no manual refresh.
                assertFalse(repo.state.value.loginRequired);assertEquals(account,repo.state.value.account)
                assertEquals(session,repo.state.value.sessionId)
                workers.forEach {w->assertEquals("完整完成结果",entries(w).single().text)}
                evidence("offline-observed.json").writeText(json("fixture" to true,"loginPreserved" to true,"cachePreserved" to true).toString())
                until {evidence("reconnected-confirmed").exists()}
                val resumedAt=System.currentTimeMillis();scenario.moveToState(Lifecycle.State.RESUMED)
                until(35000){entries(workers[0]).any {it.text=="断线期间的新结果"&&it.state=="completed"}}
                assertEquals(session,repo.state.value.sessionId);assertFalse(repo.state.value.loginRequired)
                assertEquals("",repo.state.value.activeWorker)
                evidence("recovered.json").writeText(json("fixture" to true,"actualActivityResumed" to true,"sameSession" to true,
                    "completionBeforeOpen" to true,"durationMs" to System.currentTimeMillis()-resumedAt).toString())
            }finally{
                val db=LocalStore(context);val account=repo.state.value.account
                evidence("diagnostic.json").writeText(json("fixture" to true,"lifecycle" to scenario.state.toString(),
                    "authenticated" to repo.state.value.authenticated,"error" to repo.state.value.error,
                    "workers" to org.json.JSONArray(workers.map {w->
                        val key=conversationScope(account,c.str("device"),w)
                        json("worker" to w,"preview" to db.get("preview-state:$key"),"messages" to org.json.JSONArray(db.entries(key).map {it.toJson()}))
                    })).toString())
                // Host restores the isolated listener before asking cleanup.
                evidence("cleanup-requested").writeText("restore only the fixture transport")
                until {evidence("cleanup-ready").exists()}
                if(loggedIn){repo.logout().join();assertFalse(repo.state.value.authenticated)}
                evidence("logout.json").writeText(json("fixtureLoggedOut" to true).toString())
            }
        }
    }
}
