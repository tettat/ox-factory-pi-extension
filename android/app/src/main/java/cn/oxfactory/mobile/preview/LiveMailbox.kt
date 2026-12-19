package cn.oxfactory.mobile.preview

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

@Composable fun LiveMailbox(s: HubUiState, worker: HubWorker, back:()->Unit) {
    var folder by rememberSaveable(s.account,s.selected,worker.id) {mutableStateOf("all")}
    var opened by rememberSaveable(s.account,s.selected,worker.id) {mutableStateOf("")}
    val rows=remember(s.messages,worker.id,folder) {mailboxEntries(s.messages,worker.id,worker.name,folder)}
    val entry=s.messages.find {it.kind=="mail" && it.id==opened}
    val clipboard=LocalClipboardManager.current
    BackHandler(opened.isNotBlank()) {opened=""}
    Column(Modifier.fillMaxSize().navigationBarsPadding()) {
        Row(Modifier.fillMaxWidth().background(fc.paper).heightIn(min=56.dp),verticalAlignment=Alignment.CenterVertically) {
            GlyphButton(Icons.Outlined.ArrowBack,if(entry==null) "返回会话" else "返回消息盒子",{if(entry==null) back() else opened=""})
            Column(Modifier.weight(1f).padding(vertical=7.dp)) {
                Text(if(entry==null) "消息盒子" else "站内信",style=MaterialTheme.typography.titleMedium)
                Text(worker.name,style=MaterialTheme.typography.bodySmall,color=fc.secondary,maxLines=1,overflow=TextOverflow.Ellipsis)
            }
            if(entry!=null) GlyphButton(Icons.Outlined.ContentCopy,"复制站内信",{clipboard.setText(AnnotatedString(entry.text))})
        }
        if(entry==null) {
            CompactChoice(folder,listOf("all" to "全部","received" to "收件","sent" to "发件"),{folder=it},Modifier.fillMaxWidth().padding(horizontal=20.dp,vertical=14.dp))
            LazyColumn(Modifier.fillMaxSize(),contentPadding=PaddingValues(bottom=24.dp)) {
                items(rows,key={it.id}) { mail ->
                    val sent=mailIsSent(mail,worker.id,worker.name)
                    val peer=if(sent) mail.recipient else mail.sender.ifBlank {mail.state}
                    Row(Modifier.fillMaxWidth().clickable {opened=mail.id}.padding(horizontal=20.dp,vertical=16.dp),verticalAlignment=Alignment.Top) {
                        Surface(color=fc.tint,shape=RoundedCornerShape(12.dp)) {Icon(if(sent) Icons.Outlined.NorthEast else Icons.Outlined.SouthWest,null,Modifier.padding(10.dp).size(20.dp),fc.accent)}
                        Column(Modifier.weight(1f).padding(start=12.dp)) {
                            Row(verticalAlignment=Alignment.CenterVertically) {
                                Text(peer.ifBlank {if(sent) "发出的信" else "收到的信"},Modifier.weight(1f).padding(end=8.dp),style=MaterialTheme.typography.titleMedium,maxLines=1,overflow=TextOverflow.Ellipsis)
                                Text(timeLabel(mail.time),style=MaterialTheme.typography.bodySmall,color=fc.faint)
                            }
                            Text(mail.text.replace(Regex("\\s+")," "),Modifier.padding(top=5.dp),maxLines=2,overflow=TextOverflow.Ellipsis,color=fc.secondary,style=MaterialTheme.typography.bodyMedium)
                        }
                    }
                    Hairline(Modifier.padding(start=72.dp,end=20.dp))
                }
                if(rows.isEmpty()) item {Box(Modifier.fillMaxWidth().padding(vertical=56.dp),contentAlignment=Alignment.Center) {Text("暂无站内信",color=fc.secondary)}}
            }
        } else {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp)) {
                val sender=entry.sender.ifBlank {entry.state}
                if(sender.isNotBlank()) Text("发件人  $sender",style=MaterialTheme.typography.labelLarge,color=fc.accent)
                if(entry.recipient.isNotBlank()) Text("收件人  ${entry.recipient}",Modifier.padding(top=5.dp),style=MaterialTheme.typography.bodyMedium,color=fc.secondary)
                if(entry.time>0) Text(timeLabel(entry.time),Modifier.padding(top=8.dp),style=MaterialTheme.typography.bodySmall,color=fc.faint)
                Hairline(Modifier.padding(vertical=20.dp))
                NativeMarkdown(entry.text,Modifier.fillMaxWidth(),s.chatFont,ViewerSource(s.account,s.selected,worker.id))
            }
        }
    }
}
