package cn.oxfactory.mobile.qa

import android.app.Activity
import android.os.Bundle
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.WindowManager
import android.widget.*
import org.json.JSONObject

/** Does not connect to a factory. Evidence contains synthetic counters and text only. */
class ControlWorkspaceActivity:Activity(){
    private var taps=0
    private var scrollY=0
    private var secure=false
    private lateinit var editor:EditText
    private fun save(){
        if(!::editor.isInitialized)return
        openFileOutput("workspace-effect.json",MODE_PRIVATE).use{it.write(JSONObject()
            .put("displayId",windowManager.defaultDisplay.displayId).put("taps",taps).put("scrollY",scrollY)
            .put("input",editor.text.toString()).put("selectionStart",editor.selectionStart)
            .put("selectionEnd",editor.selectionEnd).put("secure",secure).toString().toByteArray())}
    }
    override fun onCreate(state:Bundle?){
        super.onCreate(state)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val root=LinearLayout(this).apply{
            orientation=LinearLayout.VERTICAL;setPadding(20,20,20,20)
            setBackgroundColor(0xfffffaeb.toInt());isFocusableInTouchMode=true
        }
        setContentView(root)
        root.addView(TextView(this).apply{text="独立屏幕合成测试";textSize=20f},LinearLayout.LayoutParams(-1,70))
        val button=Button(this).apply{text="点击计数 0"}
        root.addView(button,LinearLayout.LayoutParams(-1,120))
        button.setOnClickListener{taps++;button.text="点击计数 $taps";root.requestFocus();save()}
        editor=object : EditText(this) {
            override fun onSelectionChanged(start:Int,end:Int){super.onSelectionChanged(start,end);save()}
        }.apply{
            hint="副屏输入"
            inputType=InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
            addTextChangedListener(object:TextWatcher{
                override fun beforeTextChanged(s:CharSequence?,start:Int,count:Int,after:Int){}
                override fun onTextChanged(s:CharSequence?,start:Int,before:Int,count:Int){save()}
                override fun afterTextChanged(s:Editable?){}
            })
        }
        root.addView(editor,LinearLayout.LayoutParams(-1,130))
        val actions=LinearLayout(this)
        fun option(label:String,clicked:()->Unit){
            actions.addView(Button(this).apply{text=label;setOnClickListener{clicked()}},LinearLayout.LayoutParams(0,96,1f))
        }
        option("选中表情"){
            if(editor.length()>=3){editor.requestFocus();editor.setSelection(1,3);save()}
        }
        option("保护窗口"){
            secure=!secure
            if(secure)window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
            editor.requestFocus();save()
        }
        root.addView(actions,LinearLayout.LayoutParams(-1,96))
        val scroll=ScrollView(this);val items=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL}
        repeat(50){i->items.addView(TextView(this).apply{text="测试项目 $i";textSize=24f;setPadding(0,20,0,20)})}
        scroll.addView(items);root.addView(scroll,LinearLayout.LayoutParams(-1,0,1f))
        scroll.setOnScrollChangeListener{_,_,y,_,_->scrollY=y;save()}
        root.requestFocus();save()
    }
}
