package cn.oxfactory.mobile.preview

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException

@Composable internal fun LiveDeliveryConversation(repo:HubRepository,s:HubUiState,d:Delivery,back:()->Unit) {
    var thread by remember(d.account,d.id) {mutableStateOf(deliveryConversation(d,if(d.device==s.selected && d.worker==s.activeWorker)s.messages else emptyList()))}
    var loading by remember(d.account,d.id) {mutableStateOf(false)}
    var error by remember(d.account,d.id) {mutableStateOf("")}
    var retry by remember(d.account,d.id) {mutableIntStateOf(0)}
    val clipboard=LocalClipboardManager.current
    BackHandler(onBack=back)
    LaunchedEffect(d.account,d.id,retry) {
        try {
            thread=repo.readDeliveryConversation(d)
            loading=true;error=""
            thread=repo.readDeliveryConversation(d,refresh=true)
        } catch(e:CancellationException) {throw e}
        catch(e:Exception) {error=safeError(e)}
        finally {loading=false}
    }
    // The already-running chat refresh can update this view without an extra
    // polling loop. Other devices are fetched only by opening or refreshing.
    LaunchedEffect(s.messages,d.result) {
        if(d.account==s.account && d.device==s.selected && d.worker==s.activeWorker) {
            val fresh=deliveryConversation(d,s.messages)
            if(fresh.replyJobId.isNotBlank() && fresh.answers.isNotEmpty())thread=fresh
        }
    }
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().padding(horizontal=8.dp),verticalAlignment=Alignment.CenterVertically) {
            GlyphButton(Icons.Outlined.ArrowBack,"返回发送记录",back)
            Text("本条对话",Modifier.weight(1f),style=MaterialTheme.typography.titleMedium)
            if(loading) Box(Modifier.size(48.dp),contentAlignment=Alignment.Center) {TinyRefresh()}
            else GlyphButton(Icons.Outlined.Refresh,"更新本条对话",{retry++})
        }
        LazyColumn(Modifier.fillMaxWidth().heightIn(max=560.dp),contentPadding=PaddingValues(20.dp),verticalArrangement=Arrangement.spacedBy(16.dp)) {
            item("question") {MessageCard(repo,s,d.worker,thread.question,{clipboard.setText(AnnotatedString(thread.question.text))},device=d.device){error=it}}
            items(thread.answers,key={it.id}) {entry->MessageCard(repo,s,d.worker,entry,{clipboard.setText(AnnotatedString(entry.text))},device=d.device){error=it}}
            if(error.isNotBlank()) item("error") {Text(error,color=fc.danger,maxLines=3,overflow=TextOverflow.Ellipsis,style=MaterialTheme.typography.bodySmall)}
        }
    }
}
