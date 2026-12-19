package cn.oxfactory.mobile.preview

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

@Composable fun AccountQuotaPage(repo:HubRepository,s:HubUiState){
    val d=s.device
    LaunchedEffect(s.account,s.selected,s.sessionId,s.authenticated,s.loginRequired,d?.online,d?.role,d?.accountQuota){
        repo.accountQuota()
    }
    val scoped=s.quota.takeIf{it.key==quotaKey(s.account,s.selected)}
    val panel=when{
        s.loginRequired->QuotaPanelState(notice="auth")
        d!=null&&d.role !in listOf("owner","operator","viewer")->QuotaPanelState(notice="denied")
        else->scoped?:QuotaPanelState(loading=d!=null)
    }
    QuotaContent(panel,d?.online==true && s.authenticated && d.accountQuota && panel.notice !in setOf("auth","denied")){repo.accountQuota(true)}
}
@Composable internal fun QuotaContent(panel:QuotaPanelState,canRefresh:Boolean,onRefresh:()->Unit){
    // UI clock only. Do not query the connector when a countdown changes.
    val now by produceState(System.currentTimeMillis()){while(true){value=System.currentTimeMillis();delay(5_000)}}
    val report=panel.report
    val cooldown=report?.checked?.let{quotaFresh(it,now,true)}==true && panel.notice.isEmpty()
    LazyColumn(contentPadding=PaddingValues(horizontal=20.dp,vertical=12.dp),verticalArrangement=Arrangement.spacedBy(10.dp)){
        item("stamp"){
            Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically){
                Column(Modifier.weight(1f)){
                    Text(if(report==null)"账号额度" else "最近查询 "+quotaTime(report.checked),style=MaterialTheme.typography.titleMedium)
                    Text("北京时间",style=MaterialTheme.typography.labelMedium,color=fc.secondary)
                }
                if(panel.loading) CircularProgressIndicator(Modifier.padding(12.dp).size(20.dp),strokeWidth=2.dp,color=fc.accent)
                else {
                    if(canRefresh && cooldown) Text("${((report.checked+30_000-now+999)/1000).coerceIn(1,30)}秒后可刷新",style=MaterialTheme.typography.labelSmall,color=fc.secondary)
                    IconButton(onClick=onRefresh,enabled=canRefresh&&!cooldown){Icon(Icons.Outlined.Refresh,"刷新额度")}
                }
            }
        }
        val note=when(panel.notice){
            "auth"->"配对已失效，请重新连接";"denied"->"当前配对无权查看额度";"noDevice"->"请选择工厂设备"
            "unsupported"->"当前中转或电脑连接器尚不支持额度查询"
            "offline"->if(report==null)"设备离线，暂不可查" else "设备离线 · 历史读数"
            "failed"->if(report==null)"暂不可查，可稍后刷新" else "刷新失败 · 历史读数"
            else->""
        }
        if(note.isNotEmpty())item("notice"){Text(note,color=fc.secondary,style=MaterialTheme.typography.bodyMedium)}
        if(report!=null) items(report.rows,key={it.provider}){row->
            QuotaCard(row,now,panel.notice.isNotBlank() || now-row.checked>=300_000)
        }
    }
}
@Composable private fun QuotaCard(row:ProviderQuota,now:Long,old:Boolean){
    Surface(modifier=Modifier.fillMaxWidth(),shape=RoundedCornerShape(18.dp),color=fc.paper) {
        Column(Modifier.padding(horizontal=16.dp,vertical=14.dp),verticalArrangement=Arrangement.spacedBy(6.dp)){
            Text(row.name,style=MaterialTheme.typography.titleMedium,fontWeight=FontWeight.SemiBold)
            val status=when(row.state){"login"->"未登录";"denied"->"暂不可查 · 账号无权查看";"unconfigured"->"暂不可查 · 本机未配置";"unavailable"->"暂不可查";else->""}
            if(status.isNotBlank())Text(status,color=fc.secondary,style=MaterialTheme.typography.bodyMedium)
            if(row.observed!=null && (old||row.state!="available"))
                Text("历史读数 · "+quotaTime(row.observed),color=fc.secondary,style=MaterialTheme.typography.labelMedium)
            for((group,windows) in row.windows.groupBy{it.groupName}){
                if(group.isNotEmpty())Text(group,Modifier.padding(top=4.dp),color=fc.secondary,style=MaterialTheme.typography.labelLarge)
                for(w in windows){
                    Column(Modifier.fillMaxWidth().padding(vertical=3.dp)){
                        Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically){
                            Text(w.label,Modifier.weight(1f),style=MaterialTheme.typography.bodyMedium)
                            Text(quotaPercent(w.remaining),style=MaterialTheme.typography.titleMedium,color=fc.accent)
                        }
                        if(w.remaining!=null) Box(Modifier.fillMaxWidth().padding(vertical=4.dp).height(3.dp).clip(RoundedCornerShape(3.dp)).background(fc.accent.copy(alpha=.10f))){
                            Box(Modifier.fillMaxHeight().fillMaxWidth((w.remaining/100.0).toFloat().coerceIn(0f,1f)).background(fc.accent))
                        }
                        Text(if(w.reset==null)quotaCountdown(null,now) else quotaTime(w.reset)+" · "+quotaCountdown(w.reset,now),style=MaterialTheme.typography.labelMedium,color=fc.secondary)
                    }
                }
            }
            Text("查询 "+quotaTime(row.checked),color=fc.faint,style=MaterialTheme.typography.labelSmall)
        }
    }
}
