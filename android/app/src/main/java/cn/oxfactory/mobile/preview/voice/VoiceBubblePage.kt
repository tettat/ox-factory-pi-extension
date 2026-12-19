package cn.oxfactory.mobile.preview.voice

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import cn.oxfactory.mobile.preview.*

@Composable fun VoiceBubblePage(close:()->Unit) {
    val context=LocalContext.current;val app=context.applicationContext as OxApplication;val control=app.voiceBubble
    val state by control.state.collectAsStateWithLifecycle();val hub by app.repository.state.collectAsStateWithLifecycle()
    var permissions by remember {mutableStateOf(control.permissionsReady())}
    var picker by remember {mutableStateOf(false)};var query by remember {mutableStateOf("")}
    val lifecycle=androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {val observer=LifecycleEventObserver {_,event->if(event==Lifecycle.Event.ON_RESUME)permissions=control.permissionsReady()};lifecycle.addObserver(observer);onDispose {lifecycle.removeObserver(observer)}}
    val microphone=rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {permissions=control.permissionsReady()}
    val notifications=rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().heightIn(min=56.dp),verticalAlignment=Alignment.CenterVertically) {
            GlyphButton(Icons.Outlined.ArrowBack,"返回设置",close);Text(if(picker)"选择接线员" else "语音接线球",style=MaterialTheme.typography.titleLarge)
        }
        if(picker) {
            androidx.activity.compose.BackHandler {picker=false}
            OutlinedTextField(query,{query=it},Modifier.fillMaxWidth().padding(16.dp),placeholder={Text("找员工")},singleLine=true,leadingIcon={Icon(Icons.Outlined.Search,null)})
            LazyColumn(Modifier.weight(1f),contentPadding=PaddingValues(bottom=24.dp)) {
                hub.devices.filter {it.role in listOf("owner","operator")}.forEach {d->
                    val workers=d.workers.filter {query.isBlank()||it.name.contains(query,true)}
                    if(workers.isNotEmpty())item(key="device:${d.id}"){SectionTitle(d.name)}
                    items(workers,key={"${d.id}:${it.id}"}) {w->RowAction(Icons.Outlined.Person,w.name,if(w.busy)"工作中" else "",onClick={control.choose(VoiceRecipient(hub.account,hub.endpoint,d.id,w.id,w.name,d.name));picker=false})}
                }
                if(hub.devices.isEmpty())item {Text("连接工厂后选择接线员",Modifier.padding(20.dp),color=fc.secondary)}
            }
        } else LazyColumn(contentPadding=PaddingValues(20.dp),verticalArrangement=Arrangement.spacedBy(18.dp)) {
            item {CardGroup {
                RowAction(Icons.Outlined.BubbleChart,"语音接线球",if(state.running)"已开启" else if(state.enabled)"等待恢复" else "",onClick={if(state.enabled)control.disable()else (context as? Activity)?.let(control::enable)},trailing={Switch(state.enabled,{enabled->if(enabled){if(Build.VERSION.SDK_INT>=33)notifications.launch(Manifest.permission.POST_NOTIFICATIONS);(context as? Activity)?.let(control::enable)}else control.disable()},enabled=state.enabled||(permissions&&state.recipient!=null))})
                Hairline();RowAction(Icons.Outlined.SupportAgent,"接线员",state.recipient?.name ?: "未选择",subtitle=state.recipient?.deviceName.orEmpty(),onClick={picker=true})
            }}
            item {Text("轻点打开工厂，长按说话。拖动时只移动；停稳后继续按住即可说话。松开发送，移远取消。",color=fc.secondary,style=MaterialTheme.typography.bodyMedium)}
            if(!permissions)item {CardGroup {
                if(!Settings.canDrawOverlays(context))RowAction(Icons.Outlined.Layers,"允许悬浮显示",onClick={runCatching {context.startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,Uri.parse("package:${context.packageName}")))}.onFailure {control.issue("请在系统设置中允许悬浮窗")}})
                RowAction(Icons.Outlined.Mic,"允许麦克风",onClick={microphone.launch(Manifest.permission.RECORD_AUDIO)})
            }}
            if(state.preparing)item {Row(verticalAlignment=Alignment.CenterVertically){CircularProgressIndicator(Modifier.size(16.dp),strokeWidth=2.dp);Text("准备离线语音…",Modifier.padding(start=12.dp),color=fc.secondary)}}
            if(state.issue.isNotBlank())item {Text(state.issue,color=fc.secondary,style=MaterialTheme.typography.bodySmall)}
            item {CardGroup {RowAction(Icons.Outlined.OfflineBolt,"中文离线识别","本机",subtitle="音频不保存、不上传；只发送识别文字",onClick={})}}
            if(state.drafts.isNotEmpty())item {SectionTitle("待发送文字")}
            items(state.drafts,key={it.id}) {d->CardGroup {Column(Modifier.padding(16.dp)) {
                Text("${d.recipient.name} · ${d.recipient.deviceName}",style=MaterialTheme.typography.labelMedium,maxLines=1,overflow=TextOverflow.Ellipsis,color=fc.secondary)
                SelectionContainer {Text(d.text,Modifier.padding(vertical=10.dp))}
                Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.End) {TextButton({control.remove(d.id)}){Text("删除")};TextButton({control.submit(d)}){Text("重试")}}
            }}}
        }
    }
}
