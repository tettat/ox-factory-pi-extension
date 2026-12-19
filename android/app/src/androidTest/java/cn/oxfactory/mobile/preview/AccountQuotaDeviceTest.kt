package cn.oxfactory.mobile.preview

import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.runtime.collectAsState
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** Opt-in paired fixture only. Reads real device quota, no factory employee/turn or production app storage. */
@RunWith(AndroidJUnit4::class)
class AccountQuotaDeviceTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private fun nodes():List<AccessibilityNodeInfo>{
        val out=mutableListOf<AccessibilityNodeInfo>()
        fun walk(n:AccessibilityNodeInfo?){if(n==null)return;out+=n;for(i in 0 until n.childCount)walk(n.getChild(i))}
        val root=inst.uiAutomation.rootInActiveWindow;root?.refresh();walk(root);return out
    }
    private fun matches(n:AccessibilityNodeInfo,s:String)=listOf(n.text,n.contentDescription).any{it?.toString()?.contains(s)==true}
    private fun awaitUi(what:String,p:()->Boolean){val end=System.currentTimeMillis()+10000;while(System.currentTimeMillis()<end){if(p())return;Thread.sleep(130)};fail(what)}
    private fun click(s:String){
        awaitUi("control not clickable: $s"){
            var n=nodes().firstOrNull{matches(it,s)}
            while(n!=null){if(n.isClickable&&n.isEnabled&&n.performAction(AccessibilityNodeInfo.ACTION_CLICK))return@awaitUi true;n=n.parent};false
        }
    }
    @Test fun pairedRealRemainingQuotaOnUsagePage()=runBlocking{
        val ctx=inst.targetContext
        org.junit.Assume.assumeTrue(ctx.packageName=="cn.oxfactory.mobile.quotaqa")
        val cfg=File(ctx.filesDir,"qa-quota.json");check(cfg.isFile){"Missing temporary isolated pairing"}
        val j=JSONObject(cfg.readText());cfg.delete()
        val origin=j.str("origin");val device=j.str("device")
        check(j.optBoolean("fixture")&&origin=="http://$HOME_LAN_HOST:28797"&&device.startsWith("qa_quota_"))
        val repo=(ctx.applicationContext as OxApplication).repository
        ActivityScenario.launch(AppActivity::class.java).use { scenario->
            try{
                repo.login(origin,j.str("code")).join();j.remove("code")
                val connected=withTimeout(20_000){repo.state.first{it.authenticated&&it.endpoint==origin&&it.devices.any{d->d.id==device&&d.online&&d.accountQuota}}}
                assertEquals("viewer",connected.devices.first{it.id==device}.role)
                repo.selectDevice(device)
                scenario.onActivity{a->a.setContent{FactoryTheme("paper"){LiveUsage(repo,repo.state.collectAsState().value)}}}
                val r=withTimeout(55_000){repo.state.first{it.quota.report!=null&&!it.quota.loading}}.quota.report!!
                assertEquals(1,r.rows.count{it.provider=="codex"})
                for(id in listOf("codex","agy")){
                    val row=r.rows.first{it.provider==id}
                    assertEquals("Requires real $id login on the QA computer","available",row.state)
                    val w=row.windows.first{it.remaining!=null&&it.reset!=null}
                    awaitUi("missing real $id percentage or Beijing reset time"){
                        val ns=nodes()
                        ns.any{matches(it,row.name)}&&ns.any{matches(it,quotaPercent(w.remaining))}&&ns.any{matches(it,quotaTime(w.reset))}
                    }
                }
                click("Token 用量");awaitUi("token tab did not open"){nodes().any{matches(it,"员工用量")}}
                click("剩余额度");awaitUi("quota tab did not reopen"){nodes().any{matches(it,"最近查询")}}
                assertEquals(r.checked,repo.state.value.quota.report!!.checked)
                // Real button and a genuinely new query (no fake app or connector clock).
                val ms=(r.checked+31000-System.currentTimeMillis()).coerceIn(0,32000)
                kotlinx.coroutines.delay(ms);click("刷新额度")
                val again=withTimeout(55_000){repo.state.first{(it.quota.report?.checked?:0)>r.checked&&!it.quota.loading}}
                assertEquals("available",again.quota.report!!.rows.first{it.provider=="agy"}.state)
                Unit
            }finally{if(repo.state.value.authenticated&&repo.state.value.endpoint==origin)repo.logout().join()}
        }
    }
}
