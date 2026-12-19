package cn.oxfactory.mobile.preview

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle

@Composable internal fun DeviceToolsPage(close:()->Unit) {
    val controller=(LocalContext.current.applicationContext as OxApplication).deviceTools
    val s by controller.state.collectAsStateWithLifecycle()
    var writeRequested by remember {mutableStateOf(false)}
    val calendarPermission=rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        val read=controller.permission(Manifest.permission.READ_CALENDAR)
        controller.edit(controller.state.value.grant.copy(read=read,write=writeRequested&&controller.permission(Manifest.permission.WRITE_CALENDAR)))
        controller.loadCalendars()
    }
    val notificationPermission=rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {if(it)controller.enable()}
    fun toggleConnection(enable:Boolean) {
        if(!enable)controller.disable()
        else if(s.available&&!s.busy) {
            if(Build.VERSION.SDK_INT>=33 && !controller.permission(Manifest.permission.POST_NOTIFICATIONS))notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
            else controller.enable()
        }
    }
    fun toggleRead(read:Boolean) {
        if(read){writeRequested=false;calendarPermission.launch(arrayOf(Manifest.permission.READ_CALENDAR))}
        else controller.edit(s.grant.copy(read=false,write=false))
    }
    fun toggleWrite(write:Boolean) {
        if(write){writeRequested=true;calendarPermission.launch(arrayOf(Manifest.permission.READ_CALENDAR,Manifest.permission.WRITE_CALENDAR))}
        else controller.edit(s.grant.copy(write=false))
    }
    LaunchedEffect(Unit){controller.refresh()}
    Column(Modifier.fillMaxSize().navigationBarsPadding()) {
        Row(Modifier.fillMaxWidth().heightIn(min=56.dp),verticalAlignment=Alignment.CenterVertically) {
            GlyphButton(Icons.Outlined.ArrowBack,"返回设置",close)
            Text("手机工具",Modifier.weight(1f),style=MaterialTheme.typography.titleMedium)
            if(s.busy)TinyRefresh() else GlyphButton(Icons.Outlined.Refresh,"更新手机工具",controller::refresh)
        }
        LazyColumn(contentPadding=PaddingValues(20.dp),verticalArrangement=Arrangement.spacedBy(16.dp)) {
            item {CardGroup {
                RowAction(Icons.Outlined.Devices,"允许电脑访问",subtitle=if(s.running)"已连接" else if(s.grant.enabled)"正在连接" else null,onClick={toggleConnection(!s.grant.enabled)},trailing={
                    Switch(s.grant.enabled,::toggleConnection,enabled=s.available&&!s.busy)
                })
            }}
            if(s.error.isNotBlank()) item {Text(s.error,color=fc.danger,style=MaterialTheme.typography.bodySmall)}
            item {SectionTitle("日历权限");CardGroup {
                RowAction(Icons.Outlined.EventNote,"读取日程",onClick={toggleRead(!s.grant.read)},trailing={Switch(s.grant.read,::toggleRead)});Hairline()
                RowAction(Icons.Outlined.EventAvailable,"新增日程",onClick={toggleWrite(!s.grant.write)},trailing={Switch(s.grant.write,::toggleWrite)})
            }}
            if(s.grant.read) item {
                SectionTitle("可访问的日历")
                if(s.calendars.isEmpty())Text("暂无可用日历",color=fc.secondary,style=MaterialTheme.typography.bodySmall)
                else CardGroup {s.calendars.forEachIndexed {index,c->
                    if(index>0)Hairline()
                    val selected=c.id in s.grant.calendars
                    val change:(Boolean)->Unit={checked->controller.edit(s.grant.copy(calendars=if(checked)(s.grant.calendars+c.id).take(20).toSet() else s.grant.calendars-c.id))}
                    RowAction(Icons.Outlined.CalendarMonth,deviceCalendarLabel(c.name),subtitle=if(c.writable)null else "只读",onClick={change(!selected)},trailing={Checkbox(selected,change)})
                }}
            }
            item {
                SectionTitle("可访问的电脑")
                if(s.computers.isEmpty())Text("请先连接已配对的工厂",color=fc.secondary,style=MaterialTheme.typography.bodySmall)
                else CardGroup {s.computers.forEachIndexed {index,c->
                    if(index>0)Hairline()
                    val selected=c.id in s.grant.computers
                    val change:(Boolean)->Unit={checked->controller.edit(s.grant.copy(computers=if(checked)(s.grant.computers+c.id).take(10).toSet() else s.grant.computers-c.id))}
                    RowAction(Icons.Outlined.Computer,c.name,onClick={change(!selected)},trailing={Checkbox(selected,change)})
                }}
            }
            item {Text("仅访问选中的日历；后台连接可从通知关闭。",color=fc.secondary,style=MaterialTheme.typography.bodySmall)}
        }
    }
}
