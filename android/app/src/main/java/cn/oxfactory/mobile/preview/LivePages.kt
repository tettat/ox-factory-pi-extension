package cn.oxfactory.mobile.preview

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import org.json.JSONObject

@Composable fun LiveOverview(s: HubUiState,open:(String)->Unit,outbox:()->Unit,project:(String)->Unit) {
    val workers=s.workers; val jobs=s.device?.snapshot?.arr("jobs")?.objects().orEmpty()
    LazyColumn(contentPadding=PaddingValues(bottom=24.dp)) {
        item {Surface(color=WarmYellow,shape=RoundedCornerShape(22.dp),modifier=Modifier.padding(20.dp).fillMaxWidth()) {
            Column(Modifier.padding(20.dp)) {
                Text("工厂在这里。",color=Color(0xFF234D72),style=MaterialTheme.typography.headlineMedium)
                Text(s.device?.name ?: "尚未连接",color=Color(0xFF234D72),modifier=Modifier.padding(top=6.dp),maxLines=1,overflow=TextOverflow.Ellipsis)
                AdaptiveMetrics(listOf("员工" to workers.size.toString(),"工作中" to workers.count {it.busy}.toString(),"待确认" to s.deliveries.count {it.pending || it.phase=="uncertain"}.toString()),
                    Color(0xFF234D72),Color(0xFF234D72),MaterialTheme.typography.headlineMedium,MaterialTheme.typography.bodySmall,Modifier.padding(top=22.dp))
            }
        } }
        item {SectionTitle("最近员工")}
        items(workers.sortedByDescending {it.activity}.take(4),key={it.id}) {w->RowAction(Icons.Outlined.Person,w.name,if(w.busy) "工作中" else "",subtitle=w.preview.take(80).ifBlank {w.role},onClick={open(w.id)})}
        item {SectionTitle("操作与项目");RowAction(Icons.Outlined.Outbox,"发送记录",onClick=outbox)}
        items(s.device?.snapshot?.arr("projects")?.objects().orEmpty(),key={"p:${it.str("id")}"}) {p->RowAction(Icons.Outlined.Folder,p.str("name"),"${p.optInt("resourceCount")} 资料",onClick={project(p.str("id"))})}
        if(jobs.isNotEmpty()) item {SectionTitle("最近执行")}
        items(jobs.sortedByDescending {it.str("updatedAt")}.take(5),key={"job:${it.str("id")}"}) {j->Column(Modifier.padding(horizontal=20.dp,vertical=10.dp)) {Text(j.str("task","任务"),maxLines=2,overflow=TextOverflow.Ellipsis);Text("${j.str("worker")} · ${jobStateLabel(j.str("status"))}",color=fc.secondary,style=MaterialTheme.typography.bodySmall)}}
    }
}
fun jobStateLabel(s: String) = messageStatusLabel(s)

@Composable fun LiveUsage(repo: HubRepository,s: HubUiState) {
    var quota by rememberSaveable { mutableStateOf(true) }
    Column(Modifier.fillMaxSize()) {
        TabRow(if(quota)0 else 1,containerColor=fc.paper,contentColor=fc.accent) {
            Tab(quota,{quota=true},text={Text("剩余额度")})
            Tab(!quota,{quota=false},text={Text("Token 用量")})
        }
        if(quota) AccountQuotaPage(repo,s) else TokenUsagePage(repo,s)
    }
}
@Composable private fun TokenUsagePage(repo: HubRepository,s: HubUiState) {
    var days by rememberSaveable {mutableIntStateOf(7)}
    LaunchedEffect(s.account,s.selected,days) {repo.usage(days)}
    val report=s.usage?.obj("report"); val totals=report?.obj("totals") ?: JSONObject()
    val input=totals.optLong("inputTokens"); val cached=totals.optLong("cachedInputTokens"); val output=totals.optLong("outputTokens")
    LazyColumn(contentPadding=PaddingValues(horizontal=20.dp,vertical=12.dp),verticalArrangement=Arrangement.spacedBy(18.dp)) {
        item {Row(verticalAlignment=Alignment.CenterVertically) {Text("Token 用量",Modifier.weight(1f),style=MaterialTheme.typography.titleMedium);if(s.usageLoading) TinyRefresh() else TextButton({repo.usage(days,true)}) {Text("刷新")}}}
        if(s.usage==null) item {if(s.usageLoading) Box(Modifier.fillMaxWidth(),contentAlignment=Alignment.Center) {FactoryMascot("cow-truck",Modifier.width(250.dp).height(110.dp))} else EmptyState("尚无用量数据",if(s.device?.online==true) "统计由工厂返回" else "工厂离线，暂时无法更新")}
        else {
            item {Surface(color=fc.accent,shape=RoundedCornerShape(22.dp),modifier=Modifier.fillMaxWidth()) {Column(Modifier.padding(24.dp)) {
                MetricHeadline(formatTokens(input+output),fc.onAccent,MaterialTheme.typography.headlineLarge.copy(fontSize=40.sp,fontWeight=FontWeight.SemiBold))
                Text(report?.str("date").orEmpty(),color=fc.onAccent.copy(alpha=.8f),style=MaterialTheme.typography.bodySmall)
                AdaptiveMetrics(listOf("输入" to formatTokens(input),"输出" to formatTokens(output),"输入缓存" to formatTokens(cached)),
                    fc.onAccent,fc.onAccent.copy(alpha=.8f),MaterialTheme.typography.titleMedium,MaterialTheme.typography.bodySmall,Modifier.padding(top=24.dp))
            } } }
            item {Column {
                LabeledChoice("趋势",days.toString(),listOf("7" to "7 天","30" to "30 天"),{days=it.toInt()})
                val trend=s.usage.obj("trend").arr("days").objects(); val max=trend.maxOfOrNull {it.optLong("totalTokens")}.orEmptyMax()
                if(s.usage.str("source")=="directorySnapshot") Text("当前为电脑用量快照；趋势暂未取得。",color=fc.secondary,style=MaterialTheme.typography.bodySmall)
                Row(Modifier.fillMaxWidth().height(120.dp).padding(top=16.dp),verticalAlignment=Alignment.Bottom,horizontalArrangement=Arrangement.spacedBy(if(days==7)10.dp else 3.dp)) {
                    trend.forEach {d->Box(Modifier.weight(1f).height((96f*d.optLong("totalTokens")/max).coerceIn(2f,96f).dp).clip(RoundedCornerShape(5.dp)).background(if(d==trend.lastOrNull()) WarmYellow else fc.accent.copy(alpha=.55f))) }
                }
                Row(Modifier.fillMaxWidth().padding(top=8.dp),horizontalArrangement=Arrangement.SpaceBetween) {Text(trend.firstOrNull()?.str("date").orEmpty(),style=MaterialTheme.typography.bodySmall,color=fc.secondary);Text(trend.lastOrNull()?.str("date").orEmpty(),style=MaterialTheme.typography.bodySmall,color=fc.secondary)}
            } }
            item {Text("员工用量",style=MaterialTheme.typography.titleMedium)}
            items(report?.arr("workers")?.objects().orEmpty().sortedByDescending {it.obj("reported").optLong("totalTokens")},key={it.str("worker")}) {w->
                val tokens=w.obj("reported");Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {Column(Modifier.weight(1f)) {Text(s.workers.find {it.id==w.str("worker")}?.name ?: w.str("worker"),maxLines=1,overflow=TextOverflow.Ellipsis);Text("输入 ${formatTokens(tokens.optLong("inputTokens"))} · 输出 ${formatTokens(tokens.optLong("outputTokens"))}",color=fc.secondary,style=MaterialTheme.typography.bodySmall)};Text(formatTokens(tokens.optLong("totalTokens")),color=fc.accent,style=MaterialTheme.typography.titleMedium)}
            }
            item {Text("缓存包含在输入中，不重复相加。统计范围以工厂记录为准。",style=MaterialTheme.typography.bodySmall,color=fc.secondary)}
        }
    }
}
private fun Long?.orEmptyMax() = (this ?: 1).coerceAtLeast(1).toFloat()

@Composable fun ProjectSheet(repo: HubRepository,p: JSONObject,error:(String)->Unit) {
    val context=LocalContext.current
    val s by repo.state.collectAsState()
    LazyColumn(Modifier.fillMaxWidth().heightIn(max=650.dp),contentPadding=PaddingValues(horizontal=20.dp,vertical=12.dp),verticalArrangement=Arrangement.spacedBy(12.dp)) {
        item {Text(p.str("name"),style=MaterialTheme.typography.titleLarge);if(p.str("summary").isNotBlank()) Text(p.str("summary"),Modifier.padding(top=8.dp),color=fc.secondary)}
        val links=(listOfNotNull(p.optJSONObject("truth"))+p.arr("links").objects()).distinctBy {it.str("ref")}
        items(links,key={it.str("ref")}) {l->TextButton(onClick={
            openViewer(context,l.str("ref"),source=ViewerSource(s.account,s.selected,project=p.str("id")))
        },modifier=Modifier.fillMaxWidth()) {Icon(Icons.Outlined.Description,null,Modifier.size(18.dp));Text(l.str("label").ifBlank {l.str("ref")},Modifier.weight(1f).padding(start=8.dp),maxLines=2,overflow=TextOverflow.Ellipsis)} }
        if(links.isEmpty()) item {Text("项目尚未挂载资料",color=fc.secondary)}
    }
}
