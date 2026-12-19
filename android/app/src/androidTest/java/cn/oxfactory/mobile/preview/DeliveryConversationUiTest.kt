package cn.oxfactory.mobile.preview

import android.graphics.Bitmap
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class DeliveryConversationUiTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private fun nodes():List<AccessibilityNodeInfo>{val all=mutableListOf<AccessibilityNodeInfo>();fun visit(n:AccessibilityNodeInfo?){if(n==null)return;all+=n;for(i in 0 until n.childCount)visit(n.getChild(i))};val root=inst.uiAutomation.rootInActiveWindow;root?.refresh();visit(root);return all}
    private fun find(s:String)=nodes().firstOrNull {it.text?.toString()==s||it.contentDescription?.toString()==s}
    private fun waitFor(message:String,test:()->Boolean){val end=System.currentTimeMillis()+12000;while(System.currentTimeMillis()<end){if(test())return;Thread.sleep(100)};throw AssertionError(message)}
    private fun click(s:String){waitFor("Missing $s"){find(s)!=null};var n=find(s);while(n!=null&&!n.isClickable)n=n.parent;assertTrue(n?.performAction(AccessibilityNodeInfo.ACTION_CLICK)==true);Thread.sleep(300)}
    @Test fun outboxRowOpensScopedQuestionAndAnswerWithoutNavigatingChat() {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
        val repo=(inst.targetContext.applicationContext as OxApplication).repository
        val before=repo.state.value;assertFalse(before.authenticated);assertTrue(before.account.isBlank())
        val id="qa-outbox-${UUID.randomUUID()}";val worker="$id-worker";val account=before.account
        val key=conversationScope(account,id,worker)
        val w=json("id" to worker,"name" to "发送记录走查","status" to "idle")
        val device=HubDevice(id,"离线走查",false,"viewer",json("workers" to JSONArray(listOf(w))))
        val question=MessageEntry("request:r","当前提问",1,true,"request",jobId="j")
        val answer=MessageEntry("job:j","当前完整答案",4,state="completed",jobId="j")
        val other=MessageEntry("job:other","不相关回复不应出现在详情",5,state="completed",jobId="other")
        val delivery=Delivery("$id-op",account,id,worker,json("body" to json("message" to "当前提问")).toString(),"delivered","",1,result=json("request" to json("id" to "r","jobId" to "j")).toString())
        val s=HubUiState(ready=true,hasCache=true,account=account,selected=id,activeWorker=worker,devices=listOf(device),messages=listOf(question,answer,other),deliveries=listOf(delivery,delivery.copy(id="foreign",device="different-device",envelope=json("body" to json("message" to "别的工厂提问")).toString())))
        LocalStore(inst.targetContext).use {db->
            assertTrue(db.entries(key).isEmpty());db.merge(key,s.messages)
            try {ActivityScenario.launch(AppActivity::class.java).use {scenario->
                scenario.onActivity {a->a.setContent {FactoryShell(repo,s)}}
                click("发送记录");waitFor("Outbox missing"){find("当前提问")!=null}
                assertNull(find("查看会话和执行结果"));assertNull(find("别的工厂提问"))
                click("当前提问");waitFor("Scoped answer missing"){find("本条对话")!=null && find("当前完整答案")!=null}
                assertNotNull(find("当前提问"));assertNull(find("不相关回复不应出现在详情"))
                assertEquals(before.selected,repo.state.value.selected);assertEquals(before.activeWorker,repo.state.value.activeWorker)
                inst.uiAutomation.takeScreenshot()?.let {b->File(inst.targetContext.filesDir,"qa-outbox/scoped-detail.png").apply {parentFile!!.mkdirs()}.outputStream().use {b.compress(Bitmap.CompressFormat.PNG,100,it)};b.recycle()}
                click("返回发送记录");waitFor("Outbox back failed"){find("本条对话")==null && find("当前提问")!=null}
                click("当前提问");waitFor("Repeated open failed"){find("本条对话")!=null && find("当前完整答案")!=null}
            }}finally{db.writableDatabase.delete("messages","scope=?",arrayOf(key))}
        }
    }
}
