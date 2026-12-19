package cn.oxfactory.mobile.preview

import android.os.Bundle
import android.text.InputType
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.EditorInfo
import androidx.activity.compose.setContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.runtime.*
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.json.JSONObject
import java.io.File

/** Actual Android EditorInfo, not a screenshot of bullets or options constants. */
@RunWith(AndroidJUnit4::class)
class LoginInputUiTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    @Before fun isolated(){
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
        assertFalse((inst.targetContext.applicationContext as OxApplication).repository.state.value.authenticated)
    }
    private fun nodes():List<AccessibilityNodeInfo>{val all=mutableListOf<AccessibilityNodeInfo>();fun walk(n:AccessibilityNodeInfo?){if(n==null)return;all+=n;for(i in 0 until n.childCount)walk(n.getChild(i))};val root=inst.uiAutomation.rootInActiveWindow;root?.refresh();walk(root);return all}
    private fun waitFor(message:String,check:()->Boolean){val end=System.currentTimeMillis()+12000;while(System.currentTimeMillis()<end){if(check())return;Thread.sleep(100)};throw AssertionError(message)}
    private fun editor(v:View):View? {if(v.onCheckIsTextEditor())return v;if(v is ViewGroup)for(i in 0 until v.childCount)editor(v.getChildAt(i))?.let{return it};return null}
    private fun focusedInfo(scenario:ActivityScenario<AppActivity>):EditorInfo {
        var info:EditorInfo?=null
        scenario.onActivity {a->val out=EditorInfo();assertNotNull(editor(a.window.decorView)?.onCreateInputConnection(out));info=out}
        return checkNotNull(info)
    }
    private fun focus(index:Int){
        waitFor("Editable field absent"){nodes().count{it.isEditable}>index}
        assertTrue(nodes().filter{it.isEditable}[index].performAction(AccessibilityNodeInfo.ACTION_CLICK))
        waitFor("Editor did not focus"){nodes().filter{it.isEditable}.getOrNull(index)?.isFocused==true}
        inst.waitForIdleSync();Thread.sleep(200)
    }
    private fun evidence(name:String,j:JSONObject){File(inst.targetContext.filesDir,"qa-login-ime/$name.json").apply{parentFile!!.mkdirs()}.writeText(j.toString())}
    @Test fun actualLoginEditorsUseUriAndPasswordAndNextOnlyChangesFocus(){
        val repo=(inst.targetContext.applicationContext as OxApplication).repository
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            scenario.onActivity {a->a.setContent {FactoryShell(repo,HubUiState(ready=true,endpoint="https://example.invalid"))}}
            focus(0);val uri=focusedInfo(scenario)
            assertEquals(InputType.TYPE_CLASS_TEXT,uri.inputType and InputType.TYPE_MASK_CLASS)
            assertEquals(InputType.TYPE_TEXT_VARIATION_URI,uri.inputType and InputType.TYPE_MASK_VARIATION)
            assertEquals(0,uri.inputType and InputType.TYPE_TEXT_FLAG_AUTO_CORRECT)
            assertEquals(EditorInfo.IME_ACTION_NEXT,uri.imeOptions and EditorInfo.IME_MASK_ACTION)
            scenario.onActivity {a->assertTrue(editor(a.window.decorView)!!.onCreateInputConnection(EditorInfo())!!.performEditorAction(EditorInfo.IME_ACTION_NEXT))}
            waitFor("Next did not focus password"){nodes().filter{it.isEditable}.getOrNull(1)?.isFocused==true}
            val password=focusedInfo(scenario)
            assertEquals(InputType.TYPE_TEXT_VARIATION_PASSWORD,password.inputType and InputType.TYPE_MASK_VARIATION)
            assertEquals(0,password.inputType and (InputType.TYPE_TEXT_FLAG_AUTO_CORRECT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or InputType.TYPE_TEXT_FLAG_CAP_WORDS or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS))
            assertEquals(EditorInfo.IME_ACTION_DONE,password.imeOptions and EditorInfo.IME_MASK_ACTION)
            assertTrue(nodes().filter{it.isEditable}[1].isPassword)
            // Synthetic text only. Finishing the keyboard must not submit it.
            assertTrue(nodes().filter{it.isEditable}[1].performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,Bundle().apply{putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,"not-a-real-password")}))
            scenario.onActivity {a->assertTrue(editor(a.window.decorView)!!.onCreateInputConnection(EditorInfo())!!.performEditorAction(EditorInfo.IME_ACTION_DONE))}
            waitFor("Done did not clear focus"){nodes().filter{it.isEditable}.none{it.isFocused}}
            assertFalse(repo.state.value.authenticated)
            assertTrue(nodes().any{it.text?.toString()=="连接工厂"})
            evidence("correct-editor-types",JSONObject().put("uriInputType",uri.inputType).put("passwordInputType",password.inputType).put("nextFocusedPassword",true).put("doneDidNotSubmit",true))
        }
    }
    @Test fun maskingAloneIsNegativeControlNotPasswordEditorSemantics(){
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            scenario.onActivity {a->a.setContent {MaterialTheme {var text by remember{mutableStateOf("")};OutlinedTextField(text,{text=it},singleLine=true,visualTransformation=PasswordVisualTransformation())}}}
            focus(0);val old=focusedInfo(scenario)
            assertTrue(nodes().first{it.isEditable}.isPassword)
            assertNotEquals(InputType.TYPE_TEXT_VARIATION_PASSWORD,old.inputType and InputType.TYPE_MASK_VARIATION)
            assertNotEquals(0,old.inputType and InputType.TYPE_TEXT_FLAG_AUTO_CORRECT)
            evidence("legacy-negative-control",JSONObject().put("visuallyMasked",true).put("inputType",old.inputType).put("incorrectPasswordVariation",true))
        }
    }
}
