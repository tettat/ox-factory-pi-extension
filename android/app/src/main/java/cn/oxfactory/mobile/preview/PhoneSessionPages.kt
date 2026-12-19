package cn.oxfactory.mobile.preview

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

@Composable internal fun SessionsDirectory(api:PhoneSessions,s:HubUiState,open:(String)->Unit){
    val scope=rememberCoroutineScope();val access=sessionAccess(s);var epoch by remember {mutableIntStateOf(0)}
    var items by remember {mutableStateOf(emptyList<DeskSession>())};var cursor by remember{mutableStateOf<JSONObject?>(null)}
    var busy by remember{mutableStateOf(false)};var error by remember{mutableStateOf("")};var new by rememberSaveable{mutableStateOf(false)}
    fun apply(r:JSONObject,more:Boolean){val next=r.arr("items").objects().map(DeskSession::parse);items=if(more)(items+next).distinctBy{it.id} else next;cursor=r.optJSONObject("next")}
    LaunchedEffect(api,epoch,access){
        busy=true;error=""
        try{
            if(items.isEmpty()) api.cached("list",JSONObject())?.let{apply(it,false)}
            if(access.isEmpty()) apply(api.request("list",JSONObject()),false)
        }catch(e:Exception){error=sessionError(e)}finally{busy=false}
    }
    Column(Modifier.fillMaxSize()){
        Row(Modifier.fillMaxWidth().padding(start=20.dp,end=8.dp),verticalAlignment=Alignment.CenterVertically){
            Text("电脑会话",Modifier.weight(1f),style=MaterialTheme.typography.titleMedium)
            IconButton(onClick={epoch++},enabled=!busy && access.isEmpty()){Icon(Icons.Outlined.Refresh,"刷新会话")}
            TextButton(onClick={new=true},enabled=access.isEmpty()){Icon(Icons.Outlined.Add,null);Text("新建")}
        }
        val note=access.ifBlank{error};if(note.isNotBlank())Text(note,Modifier.padding(horizontal=20.dp),color=fc.secondary)
        if(busy&&items.isEmpty())LinearProgressIndicator(Modifier.fillMaxWidth())
        if (!busy && items.isEmpty() && note.isBlank()) EmptyState("还没有会话", "新建空白会话，或从员工聊天右上角选择「独立提问」。", "新建会话") { new = true }
        LazyColumn(Modifier.fillMaxSize(),contentPadding=PaddingValues(bottom=16.dp)){
            items(items,key={it.id}){row->
                Row(Modifier.fillMaxWidth().clickable{open(row.id)}.padding(horizontal=20.dp,vertical=12.dp),verticalAlignment=Alignment.CenterVertically){
                    Icon(Icons.Outlined.ChatBubbleOutline,null,tint=fc.accent)
                    Column(Modifier.weight(1f).padding(horizontal=12.dp)){
                        Text(row.title,maxLines=1,overflow=TextOverflow.Ellipsis,style=MaterialTheme.typography.titleMedium)
                        Text(row.model.ifBlank{row.backend},maxLines=1,overflow=TextOverflow.Ellipsis,color=fc.secondary,style=MaterialTheme.typography.bodySmall)
                    }
                    Text(timeLabel(row.updated),color=fc.faint,style=MaterialTheme.typography.bodySmall)
                }
                Hairline(Modifier.padding(start=58.dp,end=20.dp))
            }
            if(cursor!=null&&access.isEmpty())item{TextButton(enabled=!busy,onClick={if(!busy){val before=cursor;busy=true;scope.launch{try{apply(api.request("list",json("before" to before)),true);error=""}catch(e:Exception){error=sessionError(e)}finally{busy=false}}}},modifier=Modifier.fillMaxWidth()){Text("更多会话")}}
        }
    }
    if(new && access.isEmpty())NewDesktopSession(api,{new=false}){new=false;open(it)}
}

@Composable private fun NewDesktopSession(api:PhoneSessions,close:()->Unit,open:(String)->Unit){
    val scope=rememberCoroutineScope();var name by rememberSaveable{mutableStateOf("")};var provider by rememberSaveable{mutableStateOf("")}
    var choices by remember{mutableStateOf(emptyList<Pair<String,String>>())};var pick by remember{mutableStateOf(false)}
    var error by remember{mutableStateOf("")};var busy by remember{mutableStateOf(false)}
    LaunchedEffect(api){try{choices=api.request("providers",JSONObject()).arr("items").objects().map{it.getString("id") to it.str("name")}}catch(e:Exception){error=sessionError(e)}}
    AlertDialog(onDismissRequest={ if (!busy) close() },title={Text("新建会话")},text={Column(verticalArrangement = Arrangement.spacedBy(8.dp)){
        Text("从空白开始，不带入员工或其他会话的消息。", style = MaterialTheme.typography.bodyMedium, color = fc.secondary)
        OutlinedTextField(name,{if(it.length<=80)name=it},singleLine=true,enabled = !busy,label={Text("名称（可选）")},modifier=Modifier.fillMaxWidth())
        Box{TextButton({pick=true},enabled=!busy){Text(choices.find{it.first==provider}?.second?:"使用电脑默认模型");Icon(Icons.Outlined.ExpandMore,null)}
            DropdownMenu(pick,{pick=false}){(listOf("" to "使用电脑默认模型")+choices).forEach{(id,label)->DropdownMenuItem(text={Text(label)},onClick={provider=id;pick=false})}}
        }
        if(error.isNotBlank())Text(error,color=fc.danger)
    }},confirmButton={TextButton(enabled=!busy,onClick={if(!busy){busy=true;scope.launch{try{
        open(api.create(name, provider))
    }catch(e:Exception){error=sessionError(e)}finally{busy=false}}}}){Text(if(busy)"创建中…" else "创建")}},dismissButton={TextButton(close, enabled = !busy){Text("取消")}})
}

@Composable internal fun DesktopSessionChat(api:PhoneSessions,s:HubUiState,id:String,back:()->Unit,open:(String)->Unit){
    val scope=rememberCoroutineScope();val owner=LocalLifecycleOwner.current;val access=sessionAccess(s)
    var info by remember {mutableStateOf<DeskSession?>(null)};var turns by remember {mutableStateOf(emptyList<DeskTurn>())}
    var before by remember{mutableStateOf<Long?>(null)};var older by remember{mutableStateOf(false)}
    var error by remember{mutableStateOf("")};var epoch by remember{mutableIntStateOf(0)};var pending by remember{mutableStateOf(false)}
    var sending by remember{mutableStateOf(false)};var branching by remember{mutableStateOf(false)};var menu by remember{mutableStateOf(false)}
    var draft by remember {mutableStateOf("")}
    fun apply(r:JSONObject,prior:Boolean){
        val session = DeskSession.parse(r.getJSONObject("session"))
        require(session.id == id)
        info = session
        val batch = r.getJSONArray("turns").objects().map(DeskTurn::parse)
        val first=turns.minOfOrNull{it.seq};val keepCursor=!prior&&first!=null&&batch.firstOrNull()?.seq?.let{it>first}==true
        turns=(turns.associateBy{it.seq}+batch.associateBy{it.seq}).values.sortedBy{it.seq}
        if(!keepCursor)before=if(r.isNull("nextBeforeSeq"))null else r.getLong("nextBeforeSeq")
        if(!prior)pending=batch.any{it.state=="running"}
    }
    LaunchedEffect(api,id,epoch,access){val body=json("id" to id)
        try{
            if(info==null)api.cached("get",body)?.let{apply(it,false)}
            if(access.isEmpty())owner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED){
                do{apply(api.request("get",body),false);error="";if(pending)delay(3200)}while(pending)
            }
        }catch(e:Exception){error=sessionError(e)}
    }
    Column(Modifier.fillMaxSize().imePadding().navigationBarsPadding()){
        Row(Modifier.fillMaxWidth().heightIn(min=54.dp).padding(end=4.dp),verticalAlignment=Alignment.CenterVertically){
            GlyphButton(Icons.Outlined.ArrowBack,"返回",back)
            Column(Modifier.weight(1f)){
                Text(info?.title?:"会话",maxLines=1,overflow=TextOverflow.Ellipsis,style=MaterialTheme.typography.titleMedium)
                info?.let{Text(it.model.ifBlank{it.backend},maxLines=1,overflow=TextOverflow.Ellipsis,color=fc.secondary,style=MaterialTheme.typography.bodySmall)}
            }
            GlyphButton(Icons.Outlined.Refresh,"刷新对话",{epoch++})
            Box{IconButton(onClick={menu=true},enabled=access.isEmpty() && info != null && !branching && !sending){Icon(Icons.Outlined.MoreVert,"会话菜单")}
                DropdownMenu(menu,{menu=false}){DropdownMenuItem(text={Text("独立提问")},onClick={
                    menu=false;if(!branching){branching=true;scope.launch{try{open(api.branchFromSession(id))}catch(e:Exception){error=sessionError(e)}finally{branching=false}}}
                })}}
        }
        Hairline()
        if (branching || sending || info == null && access.isBlank() && error.isBlank()) LinearProgressIndicator(Modifier.fillMaxWidth())
        val progress = when {
            branching -> "正在创建独立会话…"
            sending -> "正在发送…"
            pending && error.isEmpty() && access.isEmpty() -> "等待电脑回复…"
            else -> ""
        }
        if (progress.isNotBlank()) Text(progress, Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
            color = fc.accent, style = MaterialTheme.typography.bodySmall)
        val note=access.ifBlank{error};if(note.isNotBlank())Text(note,Modifier.padding(horizontal=16.dp,vertical=4.dp),color=fc.secondary)
        if (info != null && turns.isEmpty() && !pending && note.isEmpty()) {
            Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
                Text("这是空白会话，消息不会发给员工。", color = fc.secondary, style = MaterialTheme.typography.bodyMedium)
            }
        } else LazyColumn(Modifier.fillMaxWidth().weight(1f),reverseLayout=true,contentPadding=PaddingValues(14.dp),verticalArrangement=Arrangement.spacedBy(12.dp)){
            items(turns.asReversed(),key={it.seq}){t->Column(Modifier.fillMaxWidth(),verticalArrangement=Arrangement.spacedBy(8.dp)){
                if(t.prompt.isNotEmpty())SessionBubble(api,id,t.seq,"prompt",t.prompt,t.promptSize,s.chatFont)
                if(t.answer.isNotEmpty())SessionBubble(api,id,t.seq,"answer",t.answer,t.answerSize,s.chatFont)
                if(t.error.isNotBlank())Text(t.error,style=MaterialTheme.typography.bodySmall,color=fc.danger)
            }}
            if(before!=null&&access.isEmpty())item{TextButton(enabled=!older,onClick={
                if(!older){older=true;val cursor=before;scope.launch{try{apply(api.request("get",json("id" to id,"beforeSeq" to cursor)),true)}catch(e:Exception){error=sessionError(e)}finally{older=false}}}
            },modifier=Modifier.fillMaxWidth()){Text("更早的消息")}}
        }
        Row(Modifier.fillMaxWidth().padding(horizontal=8.dp,vertical=4.dp),verticalAlignment=Alignment.CenterVertically){
            OutlinedTextField(draft,{draft=it},Modifier.weight(1f),maxLines=5,placeholder={Text("发消息…")},shape=RoundedCornerShape(18.dp))
            IconButton(enabled=access.isEmpty() && info != null && draft.isNotBlank() && !sending && !pending && !branching,onClick={
                if(!sending){val submitted=draft;sending=true;scope.launch{try{api.request("send",json("id" to id,"text" to submitted));if(draft==submitted)draft="";pending=true;error="";epoch++}catch(e:Exception){error=sessionError(e)}finally{sending=false}}}
            }){Icon(Icons.Outlined.ArrowUpward,"发送")}
        }
    }
}

@Composable private fun SessionBubble(api:PhoneSessions,id:String,seq:Long,field:String,preview:String,length:Int,font:ChatFont){
    val own=field=="prompt";val scope=rememberCoroutineScope();var text by remember(preview){mutableStateOf(preview)}
    var busy by remember{mutableStateOf(false)};var error by remember{mutableStateOf("")}
    Row(Modifier.fillMaxWidth(),horizontalArrangement=if(own)Arrangement.End else Arrangement.Start){
        Surface(modifier=Modifier.fillMaxWidth(if(own).90f else .96f),shape=RoundedCornerShape(15.dp),color=if(own)fc.tint else fc.paper){
            Column(Modifier.fillMaxWidth().padding(13.dp)){
                if(own)SelectionContainer{Text(text)} else NativeMarkdown(text,Modifier.fillMaxWidth(),font)
                if(text.length<length)TextButton(enabled=!busy,onClick={if(!busy){busy=true;scope.launch{try{val r=api.request("text",json("id" to id,"seq" to seq,"field" to field,"offset" to text.length));text+=r.getString("text");error=""}catch(e:Exception){error=sessionError(e)}finally{busy=false}}}}){Text("展开更多")}
                if(error.isNotBlank())Text(error,color=fc.danger)
            }
        }
    }
}
