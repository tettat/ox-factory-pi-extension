package cn.oxfactory.mobile.preview

import android.graphics.Bitmap
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** Fixture data exists only in the test APK. Never sends a model message or changes a real employee. */
@RunWith(AndroidJUnit4::class)
class WalkthroughUiTest {
    private val instrumentation get()=InstrumentationRegistry.getInstrumentation()
    private fun nodes(): List<AccessibilityNodeInfo> {
        val out=mutableListOf<AccessibilityNodeInfo>()
        fun visit(n:AccessibilityNodeInfo?) {if(n==null)return;out.add(n);for(i in 0 until n.childCount)visit(n.getChild(i))}
        visit(instrumentation.uiAutomation.rootInActiveWindow);return out
    }
    private fun find(value:String)=nodes().firstOrNull {it.text?.toString()==value || it.contentDescription?.toString()==value}
    private fun await(value:String):AccessibilityNodeInfo {
        val end=System.currentTimeMillis()+12000
        while(System.currentTimeMillis()<end) {find(value)?.let {return it};Thread.sleep(150)}
        throw AssertionError("Missing expected UI label: $value")
    }
    private fun click(value:String) {
        var n:AccessibilityNodeInfo?=await(value)
        while(n!=null && !n.isClickable)n=n.parent
        check(n!=null && n.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {"Could not click $value"}
        instrumentation.waitForIdleSync();Thread.sleep(180)
    }
    private fun screenshot(name:String) {
        instrumentation.uiAutomation.takeScreenshot()?.let {bitmap->
            File(instrumentation.targetContext.filesDir,"qa-ui/$name.png").apply {parentFile!!.mkdirs()}.outputStream().use {bitmap.compress(Bitmap.CompressFormat.PNG,100,it)}
            bitmap.recycle()
        }
    }
    private fun fixture():HubUiState {
        val w=json("id" to "qa-worker","name" to "走查员工 · 很长的名字也不挤坏布局","role" to "程序员","status" to "running")
        val device=HubDevice("qa-device","走查工厂",true,"viewer",json("workers" to JSONArray(listOf(w))))
        return HubUiState(ready=true,authenticated=false,hasCache=true,account="qa-ui-only",selected=device.id,devices=listOf(device),activeWorker="qa-worker",
            messages=listOf(MessageEntry("request:qa","请继续检查手机会话体验。",10,human=true,state="steer_accepted"),
                MessageEntry("job:qa","### 体验走查\n消息会继续更新在这一条里。\n\n- 紧凑布局\n- 不打断阅读\n\n公式：\$x^2+y^2\$",11,state="running"),
                MessageEntry("message:in","这封信只在独立消息盒子里出现。",12,kind="mail",sender="收件同事",recipient="qa-worker"),
                MessageEntry("message:out","这是发给同事的站内信。",13,kind="mail",sender="qa-worker",recipient="发件同事")))
    }
    @Test fun nestedMailboxAndBorderlessComposer() {
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            scenario.onActivity {a->a.setContent {FactoryShell((a.application as OxApplication).repository,fixture())}}
            await("更多发送选项");await("插话已送达")
            assertNull(find("这封信只在独立消息盒子里出现。"))
            click("更多发送选项");await("添加图片");await("保持排队");await("优先插话")
            assertNull(find("自动"));assertNull(find("接收 ≠ 执行完成"))
            screenshot("composer")
            click("优先插话");click("更多发送选项")
            click("更多");await("消息盒子");await("关注设置")
            assertNull(find("消息关注"));screenshot("worker-menu")
            click("消息盒子");await("收件同事");await("发件同事")
            click("收件");await("收件同事");assertNull(find("发件同事"))
            screenshot("mailbox")
            click("收件同事");await("复制站内信");await("这封信只在独立消息盒子里出现。")
            screenshot("mail-detail")
            click("返回消息盒子");click("发件");await("发件同事");assertNull(find("收件同事"))
            click("返回会话");await("更多发送选项")
            assertNull(find("这封信只在独立消息盒子里出现。"))
            click("更多");click("关注设置");await("消息关注")
            screenshot("attention")
            click("返回员工菜单");await("消息盒子");assertNull(find("消息关注"))
        }
    }
    @Test fun firstLoadShowsFeedbackButStreamPollingStaysQuiet() {
        val state=mutableStateOf(fixture().copy(loadingWorker=true))
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            scenario.onActivity {a->a.setContent {FactoryShell((a.application as OxApplication).repository,state.value)}}
            await("正在刷新")
            instrumentation.runOnMainSync {state.value=state.value.copy(loadingWorker=false,workerLoadCompletedAt=System.currentTimeMillis())}
            await("加载完成");Thread.sleep(1200)
            assertNull(find("正在刷新"));assertNull(find("加载完成"))
            instrumentation.runOnMainSync {state.value=state.value.copy(messages=state.value.messages.map {if(it.id=="job:qa")it.copy(text=it.text+"\n\n继续追加的段落。") else it})}
            Thread.sleep(400);assertNull(find("正在刷新"));assertNull(find("加载完成"))
            instrumentation.runOnMainSync {state.value=state.value.copy(messages=state.value.messages.map {if(it.id=="job:qa")it.copy(state="completed") else it})}
            await("完成");Thread.sleep(350);screenshot("stream-completed")
        }
    }

    @Test fun terminalWithoutFinalBodyEndsTheSameBubbleWithoutInventingAnAnswer() {
        val stream=MessageEntry("job:terminal","已经看过的公开过程",11,state="running",progressOnly=true)
        val state=mutableStateOf(fixture().copy(messages=listOf(stream)))
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            scenario.onActivity {a->a.setContent {FactoryShell((a.application as OxApplication).repository,state.value)}}
            await("正在思考");await(stream.text)
            val marker=detailEntries(json("jobs" to JSONArray(listOf(json("id" to "terminal","status" to "completed")))),preview=true).single()
            instrumentation.runOnMainSync {
                val device=state.value.device!!
                state.value=state.value.copy(messages=listOf(mergeEntry(stream,marker)),devices=listOf(device.copy(
                    snapshot=json("workers" to JSONArray(listOf(json("id" to "qa-worker","name" to "走查员工","status" to "idle")))))))
            }
            await("已结束");await("空闲");await(stream.text)
            assertNull(find("正在思考"));assertNull(find("完成"));assertNull(find("读取完整结果"))
            screenshot("terminal-no-final-answer")
            instrumentation.runOnMainSync {state.value=state.value.copy(messages=listOf(marker.copy(id="job:empty")))}
            await("暂无对话");assertNull(find("已结束"))
        }
    }

    @Test fun anchoredMenuClosesFromNestedLevelAndReopensRepeatedly() {
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            scenario.onActivity {a->a.setContent {FactoryShell((a.application as OxApplication).repository,fixture())}}
            await("更多")
            repeat(3) {
                click("更多");val item=await("消息盒子");val bounds=android.graphics.Rect();item.getBoundsInScreen(bounds)
                assertTrue("Menu must stay near the top-right anchor",bounds.top<instrumentation.targetContext.resources.displayMetrics.heightPixels/3)
                click("关注设置");await("消息关注");screenshot("right-attention")
                if(it%2==0)click("关闭员工菜单") else instrumentation.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
                Thread.sleep(400);assertNull(find("消息关注"));await("更多")
            }
            click("更多");await("消息盒子");screenshot("right-worker-menu")
        }
    }

    @Test fun avatarIsVerifiedScopedAndShownInConversation() {
        val context=instrumentation.targetContext;val store=AvatarStore(context)
        val bytes=java.io.ByteArrayOutputStream().use {out->
            Bitmap.createBitmap(96,96,Bitmap.Config.ARGB_8888).apply {eraseColor(android.graphics.Color.rgb(242,205,103))}.let {it.compress(Bitmap.CompressFormat.WEBP,75,out);it.recycle()};out.toByteArray()
        }
        val hash=java.security.MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") {"%02x".format(it)}
        val asset=json("hash" to hash,"mimeType" to "image/webp","data" to android.util.Base64.encodeToString(bytes,android.util.Base64.NO_WRAP))
        val file=store.save("qa-ui-only","qa-device",asset)
        try {
            assertNotNull(store.cached("qa-ui-only","qa-device",hash));assertNull(store.cached("other-account","qa-device",hash));assertNull(store.cached("qa-ui-only","other-device",hash))
            val s=fixture().copy(avatarFiles=mapOf("qa-worker" to file.absolutePath))
            ActivityScenario.launch(AppActivity::class.java).use {scenario->
                scenario.onActivity {a->a.setContent {FactoryShell((a.application as OxApplication).repository,s)}}
                await("走查员工 · 很长的名字也不挤坏布局的头像")
            }
            file.writeBytes(ByteArray(100));assertNull(store.cached("qa-ui-only","qa-device",hash));assertNull(decodeAvatarFile(file.absolutePath))
        } finally {file.delete()}
    }

    @Test fun imageResumeIsVisibleOnlyBeforeTheBusinessRequestWasSent() {
        val d=Delivery("qa-upload","qa-ui-only","qa-device","qa-worker",json("action" to "talk.send","body" to json("message" to "待上传的图片消息")).toString(),
            "upload_failed","网络中断",1,"[{}]",json("upload" to json("sent" to 4,"total" to 50)).toString())
        val state=mutableStateOf(fixture().copy(deliveries=listOf(d)))
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            scenario.onActivity {a->a.setContent {FactoryShell((a.application as OxApplication).repository,state.value)}}
            await("图片上传中断");await("继续上传");assertNull(find("查询原请求"));screenshot("image-resume")
            instrumentation.runOnMainSync {state.value=state.value.copy(deliveries=listOf(d.copy(phase="uncertain")))}
            await("查询原请求");assertNull(find("继续上传"))
        }
    }

    @Test fun markdownHasActualMathSpans() {
        val markwon=nativeMarkwon(instrumentation.targetContext,android.graphics.Color.BLACK)
        val parsed=markwon.toMarkdown("公式：\$x^2+y^2\$\n\n\\[\\frac{a}{b}\\]")
        val spans=parsed.getSpans(0,parsed.length,io.noties.markwon.ext.latex.JLatexAsyncDrawableSpan::class.java)
        assertEquals("Inline and block formulas must render, not silently fall back to raw text",2,spans.size)
    }

    @Test fun keyboardDraftAndBackKeepChatUsable() {
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            scenario.onActivity {a->a.setContent {FactoryShell((a.application as OxApplication).repository,fixture())}}
            await("更多发送选项")
            val editor=nodes().first {it.isEditable}
            assertTrue(editor.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            assertTrue(editor.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,android.os.Bundle().apply {putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,"走查草稿：不要真实发送。") }))
            await("走查草稿：不要真实发送。");Thread.sleep(500)
            val panel=await("更多发送选项");val bounds=android.graphics.Rect();panel.getBoundsInScreen(bounds)
            val screen=instrumentation.targetContext.resources.displayMetrics
            assertTrue(bounds.top>=0 && bounds.right<=screen.widthPixels && bounds.bottom<=screen.heightPixels)
            screenshot("keyboard")
            click("更多发送选项");await("保持排队")
            instrumentation.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK);Thread.sleep(300)
            await("走查草稿：不要真实发送。")
        }
    }
}
