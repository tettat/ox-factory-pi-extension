package cn.oxfactory.mobile.preview

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import cn.oxfactory.phonecontrol.*
import kotlinx.coroutines.*
import org.json.JSONObject

@Composable internal fun PhoneControlPage(close:()->Unit) {
    val context=LocalContext.current;val app=context.applicationContext as OxApplication;val control=app.phoneControl
    val state by control.client.state.collectAsStateWithLifecycle();val allowed by control.allowed.collectAsStateWithLifecycle()
    val pcs by control.computers.collectAsStateWithLifecycle();val remote by control.remoteReady.collectAsStateWithLifecycle()
    val enabled by control.enabled.collectAsStateWithLifecycle();val connectionIssue by control.issue.collectAsStateWithLifecycle()
    val devices by app.deviceTools.state.collectAsStateWithLifecycle()
    val scope=rememberCoroutineScope();val catalog=remember {control.client.availableApps()}
    var appsOpen by remember {mutableStateOf(false)};var guide by remember {mutableStateOf("")}
    var draftApps by remember {mutableStateOf<Set<String>>(emptySet())}
    var textOpen by remember {mutableStateOf(false)};var typed by remember {mutableStateOf("")}
    var error by remember {mutableStateOf("")};var busy by remember {mutableStateOf(false)}
    var screen by remember {mutableStateOf("")};var capture by remember {mutableStateOf<JSONObject?>(null)}
    val phase=state.phase
    val notifications=rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()){if(it)control.enable()}
    fun enable(){if(Build.VERSION.SDK_INT>=33&&ContextCompat.checkSelfPermission(context,Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED)notifications.launch(Manifest.permission.POST_NOTIFICATIONS) else control.enable()}
    fun open(intent:Intent){runCatching {context.startActivity(intent)}.onFailure {error="暂时无法打开，请在系统设置中操作"}}
    fun manager(){val intent=context.packageManager.getLaunchIntentForPackage("moe.shizuku.privileged.api");if(intent!=null)open(intent)else open(Intent(Intent.ACTION_VIEW,Uri.parse("https://shizuku.rikka.app/download/")))}
    suspend fun fetch(){if(screen.isBlank())return;val result=control.local("control.capture",JSONObject().put("screen",screen));if(result.optBoolean("ok"))capture=result.getJSONObject("data")else error=controlError(result.optString("error"))}
    fun action(action:String,body:JSONObject,onSuccess:()->Unit = {}){
        if(busy)return
        scope.launch {
            busy=true;error=""
            try {
                val r=control.local(action,body)
                if(!r.optBoolean("ok")){
                    val failure=controlError(r.optString("error"))
                    if(action=="control.text") { runCatching { fetch() }; error=failure }
                    else error=failure
                } else {
                    onSuccess()
                    if(action=="control.open"){screen=r.getJSONObject("data").getString("screen");typed="";delay(600);fetch()}
                    else if(action=="control.close"){screen="";capture=null;typed="";textOpen=false}
                    else{delay(350);fetch()}
                }
            }catch(e:kotlinx.coroutines.CancellationException){throw e}
            catch(_:Exception){error="操作未完成，请检查连接"}
            finally{busy=false}
        }
    }
    fun framed()=capture?.let {JSONObject().put("screen",screen).put("frame",it.getString("frame"))}
    LaunchedEffect(phase){
        if(phase!=ControlPhase.READY){screen="";capture=null;typed="";textOpen=false}
        else runCatching {val r=control.local("control.screens");val list=r.optJSONObject("data")?.optJSONArray("screens");if(list!=null&&list.length()>0){screen=list.getJSONObject(0).getString("screen");fetch()}}
    }
    LaunchedEffect(Unit){app.deviceTools.refresh();control.refresh()}
    Column(Modifier.fillMaxSize().navigationBarsPadding()) {
        Row(Modifier.fillMaxWidth().heightIn(min=56.dp),verticalAlignment=Alignment.CenterVertically){GlyphButton(Icons.Outlined.ArrowBack,"返回设置",close);Text("手机控制",Modifier.weight(1f),style=MaterialTheme.typography.titleMedium);GlyphButton(Icons.Outlined.Refresh,"检查连接",{control.refresh();app.deviceTools.refresh()})}
        LazyColumn(contentPadding=PaddingValues(20.dp),verticalArrangement=Arrangement.spacedBy(16.dp)) {
            item {CardGroup {RowAction(Icons.Outlined.TouchApp,"手机控制",subtitle=if(!enabled)"已关闭" else connectionIssue.ifBlank {when(phase){ControlPhase.OFF,ControlPhase.CONNECTING,ControlPhase.LOST->"正在重新连接";ControlPhase.READY->if(remote)"已就绪 · 工厂已连接" else if(pcs.isEmpty())"请选择允许的电脑" else "正在连接工厂";ControlPhase.MISSING->"安装 Shizuku 后继续";ControlPhase.ACTIVATE->"等待 Shizuku 启动";ControlPhase.AUTHORIZE->"需要授权连接";else->"连接未完成"}},onClick={if(!enabled)enable()else control.disable()},trailing={Switch(enabled,{if(it)enable()else control.disable()})})}}
            if(state.error.isNotBlank()||error.isNotBlank())item {Text(error.ifBlank {state.error},color=fc.danger,style=MaterialTheme.typography.bodySmall)}
            if(enabled&&!remote&&devices.error.isNotBlank())item {Text(devices.error,color=fc.secondary,style=MaterialTheme.typography.bodySmall)}
            if(enabled && phase in setOf(ControlPhase.MISSING,ControlPhase.ACTIVATE)) {
                item {CardGroup {
                    RowAction(Icons.Outlined.Wifi,"无线激活",subtitle="Android 11 及以上，无需电脑",onClick={guide="wireless"});Hairline()
                    RowAction(Icons.Outlined.Usb,"USB 激活",subtitle="连接电脑完成一次启动",onClick={guide="usb"})
                }}
            }
            if(phase==ControlPhase.AUTHORIZE)item {Button({control.client.authorize()},modifier=Modifier.fillMaxWidth()){Text("授权连接")}}
            if(enabled && phase in setOf(ControlPhase.MISSING,ControlPhase.ACTIVATE))item {TextButton({control.refresh()},modifier=Modifier.fillMaxWidth()){Text("已完成激活，继续")}}
            item {CardGroup {RowAction(Icons.Outlined.Apps,"允许的应用",value="${allowed.size} 个",onClick={draftApps=allowed;appsOpen=true})}}
            if(phase==ControlPhase.READY) {
                item {SectionTitle("工作屏");Text(if(state.workspaceAvailable)"实验能力 · 点击或滑动画面即可接管" else controlError(state.workspaceUnavailable),style=MaterialTheme.typography.bodySmall,color=fc.secondary)}
                if(!state.workspaceAvailable) { /* Do not advertise controls that this device cannot isolate. */ }
                else if(screen.isBlank()) {
                    if(allowed.isEmpty())item {TextButton({draftApps=allowed;appsOpen=true}){Text("选择允许的应用")}}
                    item {CardGroup {catalog.filter {it.first in allowed}.forEachIndexed {i,(pkg,name)->
                        if(i>0)Hairline()
                        RowAction(Icons.Outlined.OpenInNew,name,onClick={action("control.open",JSONObject().put("package",pkg))})
                    }}}
                } else {
                    item {val snap=capture;val bitmap=remember(snap){runCatching {snap?.getString("base64")?.let {Base64.decode(it,Base64.NO_WRAP)}?.let {BitmapFactory.decodeByteArray(it,0,it.size)}?.asImageBitmap()}.getOrNull()}
                        if(bitmap!=null)Image(bitmap,"工作屏预览",Modifier.fillMaxWidth().aspectRatio(9f/16).pointerInput(snap,busy){detectTapGestures {p->if(!busy&&snap!=null)action("control.tap",JSONObject().put("screen",screen).put("frame",snap.getString("frame")).put("x",(p.x/size.width*720).toInt().coerceIn(0,719)).put("y",(p.y/size.height*1280).toInt().coerceIn(0,1279)))}}
                            .pointerInput(snap,busy){var start=Offset.Zero;var end=Offset.Zero;detectDragGestures(onDragStart={start=it;end=it},onDragEnd={if(!busy&&snap!=null)action("control.swipe",JSONObject().put("screen",screen).put("frame",snap.getString("frame")).put("x",(start.x/size.width*720).toInt().coerceIn(0,719)).put("y",(start.y/size.height*1280).toInt().coerceIn(0,1279)).put("x2",(end.x/size.width*720).toInt().coerceIn(0,719)).put("y2",(end.y/size.height*1280).toInt().coerceIn(0,1279)).put("durationMs",400))}){change,_->change.consume();end=change.position}})
                        Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween){
                            IconButton({framed()?.let{action("control.key",it.put("key","back"))}},enabled=!busy&&capture!=null){Icon(Icons.Outlined.ArrowBack,"工作屏返回")}
                            if("control.text" in state.actions)IconButton({textOpen=true},enabled=!busy&&capture!=null){Icon(Icons.Outlined.Keyboard,"输入文字")}
                            IconButton({scope.launch{busy=true;try{fetch()}catch(_:Exception){error="画面暂时无法更新"}finally{busy=false}}},enabled=!busy){Icon(Icons.Outlined.Refresh,"更新画面")}
                            IconButton({action("control.close",JSONObject().put("screen",screen))},enabled=!busy){Icon(Icons.Outlined.Close,"关闭工作屏")}
                        }
                    }
                }
                if(busy)item {LinearProgressIndicator(Modifier.fillMaxWidth())}
            }
            item {SectionTitle("允许的电脑");if(devices.computers.isEmpty())Text("连接工厂后选择电脑",style=MaterialTheme.typography.bodySmall,color=fc.secondary)else CardGroup {devices.computers.forEachIndexed {i,pc->if(i>0)Hairline();val selected=pc.id in pcs;val change:(Boolean)->Unit={control.computers(if(it)pcs+pc.id else pcs-pc.id)};RowAction(Icons.Outlined.Computer,pc.name,onClick={change(!selected)},trailing={Checkbox(selected,change)})}}}
            item {Text("普通断线自动重连。Shizuku 停止或授权被撤销时，需要重新激活或授权。",style=MaterialTheme.typography.bodySmall,color=fc.secondary)}
        }
    }
    if(guide.isNotBlank())AlertDialog(onDismissRequest={guide=""},title={Text(if(guide=="usb")"USB 激活" else "无线激活")},text={Column(verticalArrangement=Arrangement.spacedBy(12.dp)){
        Text(if(guide=="usb")"1. 安装并打开官方 Shizuku。\n2. 开启 USB 调试，连接电脑并允许调试。\n3. 运行 Shizuku 页面提供的启动命令。\n4. 回到这里授权连接。" else "1. 安装并打开官方 Shizuku。\n2. 在开发者选项开启无线调试。\n3. 按 Shizuku 引导完成配对和启动。\n4. 回到这里授权连接。")
        TextButton({open(Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS))}){Text("打开开发者选项")}
    }},confirmButton={TextButton({manager()}){Text("打开 Shizuku")}},dismissButton={TextButton({guide=""}){Text("返回")}})
    if(appsOpen)AlertDialog(onDismissRequest={appsOpen=false},title={Text("允许的应用 · ${draftApps.size}/20")},text={LazyColumn(Modifier.heightIn(max=420.dp)){items(catalog.size){i->val (pkg,name)=catalog[i];val selected=pkg in draftApps;val change:(Boolean)->Unit={if(!it||draftApps.size<20)draftApps=if(it)draftApps+pkg else draftApps-pkg};RowAction(Icons.Outlined.Apps,name,subtitle=pkg,onClick={change(!selected)},trailing={Checkbox(selected,change)})}}},confirmButton={TextButton({if(draftApps!=allowed)control.apps(draftApps);appsOpen=false}){Text("完成")}},dismissButton={TextButton({appsOpen=false}){Text("取消")}})
    if(textOpen)AlertDialog(
        onDismissRequest={textOpen=false},
        title={Text("输入到工作屏")},
        text={OutlinedTextField(typed,{typed=it},minLines=2,maxLines=5,
            isError=typed.isNotEmpty()&&!ControlContract.validInputText(typed),
            supportingText={Text(if(typed.length>ControlContract.MAX_INPUT_TEXT)"输入内容过长"
                else if(typed.isNotEmpty()&&!ControlContract.validInputText(typed))"文本含不支持的控制字符"
                else "先点工作屏上的输入框。支持中文，不会替你发送。")})},
        confirmButton={TextButton({
            framed()?.let { payload ->
                textOpen=false
                action("control.text",payload.put("text",typed)){typed=""}
            }
        },enabled=!busy&&capture!=null&&ControlContract.validInputText(typed)){Text("输入")}},
        dismissButton={TextButton({textOpen=false}){Text("取消")}}
    )
}

private fun controlError(code:String)=when(code){
    "WORKSPACE_REQUIRES_ANDROID_14"->"独立工作屏需要 Android 14 或更新系统"
    "TRUSTED_DISPLAY_NOT_GRANTED"->"当前系统未开放独立工作屏权限"
    "APP_ALREADY_IN_USE"->"这个应用已有打开的页面，请先结束原页面"
    "FRAME_EXPIRED"->"请先更新画面"
    "FRAME_NOT_READY"->"画面尚未就绪，请更新"
    "DEVICE_LOCKED"->"请先解锁手机"
    "MAIN_DISPLAY_CHANGED","MAIN_DISPLAY_CONFLICT"->"主屏发生变化，操作已停止"
    "WORKSPACE_APP_CHANGED"->"工作屏页面已变化，操作已停止"
    "SCREEN_LIMIT"->"请先关闭已有工作屏"
    "CONTROL_DISABLED"->"手机控制已关闭"
    "TEXT_NOT_FOCUSED"->"请先点工作屏上的输入框；自定义输入框可能不支持"
    "TEXT_FOCUS_CHANGED"->"输入框已变化，请确认画面后再试"
    "TEXT_FIELD_PROTECTED","TEXT_WINDOW_UNVERIFIED"->"这个页面不支持远程填字，请手动输入"
    "TEXT_EDITOR_UNAVAILABLE"->"系统未开放工作屏文字输入"
    "TEXT_SELECTION_UNAVAILABLE"->"无法确认光标位置，请点一下输入框后再试"
    "TEXT_MULTILINE_UNSUPPORTED"->"这个输入框不支持换行"
    "TEXT_FIELD_LIMIT"->"内容超出了这个输入框的长度限制"
    "TEXT_EFFECT_UNCONFIRMED","TEXT_CURSOR_UNCONFIRMED"->"输入结果未确认，请先看画面，不要重复输入"
    else->"当前设备或应用暂不支持这项操作"
}
