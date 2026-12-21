package cn.oxfactory.mobile.preview

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.BackHandler
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.*
import androidx.compose.animation.core.tween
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
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import kotlinx.coroutines.delay
import org.json.JSONArray
import org.json.JSONObject

@Composable fun LiveChat(repo: HubRepository,s: HubUiState,w: HubWorker,back:()->Unit,settings:()->Unit,outbox:()->Unit,menu:@Composable ()->Unit={}) {
    var text by rememberSaveable(s.account,s.selected,w.id) {mutableStateOf(repo.draft(w.id))}
    var extra by rememberSaveable(s.account,s.selected,w.id) {mutableStateOf(false)}
    var mode by rememberSaveable(s.account,s.selected,w.id) {mutableStateOf(DEFAULT_CHAT_MODE)}
    val files=remember(s.account,s.selected,w.id,s.attachmentVersion) {repo.attachments(w.id)}
    var importing by remember(s.account,s.selected,w.id) {mutableStateOf(false)}; var problem by remember {mutableStateOf("")}
    var galleryOpen by rememberSaveable(s.account,s.selected,w.id){mutableStateOf(false)}
    var systemTarget by rememberSaveable{mutableStateOf("")}
    BackHandler(extra) {extra=false}
    val context=LocalContext.current; val scope=rememberCoroutineScope(); val keyboard=LocalSoftwareKeyboardController.current; val focus=LocalFocusManager.current
    val targetScope=conversationScope(s.account,s.selected,w.id)+":"+s.sessionId
    fun importPhotos(uris:List<android.net.Uri>) {
        if(uris.isEmpty() || importing)return
        val account=s.account;val device=s.selected;val worker=w.id;val session=s.sessionId
        val input=uris.distinct();val allowed=(PHOTO_SELECTION_LIMIT-files.size).coerceAtLeast(0)
        importing=true
        scope.launch{
            var issue=if(input.size>allowed)"每条消息最多添加 6 张图片" else ""
            try{for(uri in input.take(allowed)){
                try{repo.importImage(worker,uri,account,device,session)}
                catch(e:kotlinx.coroutines.CancellationException){throw e}
                catch(e:Exception){issue=safeError(e)}
            }}finally{importing=false}
            if(issue.isNotBlank())problem=issue
        }
    }
    val imagePicker=rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        val same=systemTarget==targetScope;systemTarget=""
        if(same)importPhotos(uris)
    }
    if(galleryOpen)ChatPhotoPicker((PHOTO_SELECTION_LIMIT-files.size).coerceAtLeast(0),onClose={galleryOpen=false},onFiles={
        galleryOpen=false;systemTarget=targetScope
        try{imagePicker.launch(arrayOf("image/*"))}
        catch(_:android.content.ActivityNotFoundException){systemTarget="";problem="手机没有可用的文件选择器"}
    },onAdd={galleryOpen=false;importPhotos(it)})
    val notifications=rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    val clipboard=LocalClipboardManager.current
    val list=rememberLazyListState(); var count by rememberSaveable(s.account,s.selected,w.id) {mutableIntStateOf(60)}
    val latestThreshold=with(LocalDensity.current){72.dp.roundToPx()}
    val awayFromLatest by remember(list,latestThreshold) {derivedStateOf {list.firstVisibleItemIndex>0||list.firstVisibleItemScrollOffset>latestThreshold}}
    PreserveChatReadingPosition(list,latestThreshold)
    val conversation=remember(s.messages) {conversationEntries(s.messages)}
    val requestIds=remember(conversation) {conversation.filter {it.human}.map {it.id.removePrefix("request:")}.toSet()}
    val earliest=conversation.firstOrNull()?.time
    val pending=s.deliveries.filter { !it.hidden &&
        !(it.phase=="delivered" && s.history.hasMore && earliest!=null && it.created<earliest) && it.device==s.selected && it.worker==w.id && JSONObject(it.result).obj("request").str("id").let {id->id.isBlank() || id !in requestIds} }
    val timeline=chatTimeline(conversation,pending)
    val displayed=timeline.take(count)
    // Only prefetch when the user actually scrolls into the last few loaded
    // rows. Do not fetch an entire archive just because the screen is tall.
    val nearTop by remember(list,displayed.size) {derivedStateOf {
        list.isScrollInProgress && displayed.size>=10 && list.firstVisibleItemIndex>0 &&
            (list.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0) >= displayed.size-5
    }}
    LaunchedEffect(nearTop,s.history.visit){
        if(nearTop && !s.history.loading && !s.history.retry && timeline.size<=count && s.history.hasMore){
            count+=CHAT_PAGE_SIZE
            repo.loadOlder()
        }
    }
    var loaded by remember(s.account,s.selected,w.id) {mutableStateOf(false)}
    LaunchedEffect(s.workerLoadCompletedAt) {if(s.workerLoadCompletedAt>0) {loaded=true;delay(850);loaded=false} else loaded=false}
    Column(Modifier.fillMaxSize().imePadding()) {
        Row(Modifier.fillMaxWidth().heightIn(min=56.dp).background(fc.paper),verticalAlignment=Alignment.CenterVertically) {
            GlyphButton(Icons.Outlined.ArrowBack,"返回员工",back)
            HubAvatar(w,32.dp)
            Column(Modifier.weight(1f).clickable(onClick=settings).padding(start=10.dp,top=6.dp,bottom=6.dp)) {
                Text(w.name,maxLines=1,overflow=TextOverflow.Ellipsis,style=MaterialTheme.typography.titleMedium)
                Text(if(s.device?.online!=true) "离线" else if(w.busy) "工作中" else "空闲",maxLines=1,overflow=TextOverflow.Ellipsis,color=fc.secondary,style=MaterialTheme.typography.bodySmall)
            }
            if(s.loadingWorker) TinyRefresh() else if(loaded) Box(Modifier.size(48.dp),contentAlignment=Alignment.Center) {Icon(Icons.Outlined.Check,"加载完成",Modifier.size(19.dp),fc.accent)}
            else GlyphButton(Icons.Outlined.Refresh,"更新会话",{repo.refresh()})
            GlyphButton(Icons.Outlined.Outbox,"发送记录",outbox)
            Box {GlyphButton(Icons.Outlined.MoreVert,"更多",settings);menu()}
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            LazyColumn(Modifier.fillMaxSize(),state=list,reverseLayout=true,contentPadding=PaddingValues(horizontal=20.dp,vertical=16.dp),verticalArrangement=Arrangement.spacedBy(20.dp)) {
                items(displayed,key={it.id}) {row->
                  val d=row.delivery
                  if(d!=null) {
                    Column(Modifier.fillMaxWidth(),horizontalAlignment=Alignment.End) {
                        Text("我 · ${timeLabel(d.created)}",color=fc.faint,style=MaterialTheme.typography.bodySmall,modifier=Modifier.padding(bottom=7.dp))
                        Surface(color=fc.tint,shape=RoundedCornerShape(16.dp,4.dp,16.dp,16.dp),modifier=Modifier.widthIn(max=340.dp)) {
                            Column(Modifier.padding(14.dp),verticalArrangement=Arrangement.spacedBy(8.dp)) {
                                if(d.text.isNotBlank())ChatBodyText(d.text,s.chatFont)
                                JSONArray(d.files).objects().map(LocalAttachment::from).forEach {file->InlineChatImage(repo,s,w.id,local=file)}
                            }
                        }
                        Row(verticalAlignment=Alignment.CenterVertically) {if(d.pending) CircularProgressIndicator(Modifier.padding(end=6.dp).size(10.dp),strokeWidth=1.dp);Text(deliveryLabel(d.phase),color=if(d.phase in listOf("failed","uncertain")) fc.danger else fc.secondary,style=MaterialTheme.typography.bodySmall)}
                        if(d.phase in listOf("preparing","upload_failed")) deliveryUploadFraction(d)?.let {LinearProgressIndicator(progress={it},modifier=Modifier.width(180.dp).padding(top=7.dp))}
                        if(d.phase in listOf("uncertain","failed","upload_failed")) Row {
                            TextButton({repo.retryDelivery(d.id)}) {Text("重试")}
                            TextButton({repo.dismissDelivery(d.id)}) {Text("移除")}
                        }
                    }
                  } else row.message?.let {entry->MessageCard(repo,s,w.id,entry,{clipboard.setText(AnnotatedString(entry.text))}) {problem=it}}
                }
                if(timeline.size>count || s.history.hasMore || s.history.loading) item(key="chat:older") {
                    val local=timeline.size>count
                    TextButton({
                        count+=CHAT_PAGE_SIZE
                        if(!local)repo.loadOlder()
                    },Modifier.fillMaxWidth(),enabled=local || !s.history.loading) {
                        Text(when {local->"更早的消息";s.history.loading->"正在加载…";s.history.retry->"重试加载更早的消息";else->"更早的消息"})
                    }
                }
                if(conversation.isEmpty() && pending.isEmpty()) item {
                    Column(Modifier.fillMaxWidth().padding(vertical=24.dp),horizontalAlignment=Alignment.CenterHorizontally) {
                        if(s.loadingWorker) FactoryMascot("running",Modifier.width(240.dp).height(108.dp))
                        else Text("暂无对话",color=fc.secondary)
                    }
                }
            }
            if(awayFromLatest) SmallFloatingActionButton(onClick={scope.launch {list.animateScrollToItem(0)}},modifier=Modifier.align(Alignment.BottomEnd).padding(12.dp),containerColor=fc.paper) {Icon(Icons.Outlined.KeyboardDoubleArrowDown,"最新消息")}
        }
        Column(Modifier.background(fc.paper).navigationBarsPadding()) {
            AnimatedVisibility(extra,enter=expandVertically(tween(if(s.reduceMotion)0 else 180))+fadeIn(tween(if(s.reduceMotion)0 else 180)),exit=shrinkVertically(tween(if(s.reduceMotion)0 else 140))+fadeOut(tween(if(s.reduceMotion)0 else 140))) {
                Column(Modifier.padding(horizontal=18.dp,vertical=10.dp),verticalArrangement=Arrangement.spacedBy(10.dp)) {
                    TextButton({keyboard?.hide();focus.clearFocus();galleryOpen=true},enabled=!importing && files.size<PHOTO_SELECTION_LIMIT,contentPadding=PaddingValues(horizontal=4.dp,vertical=8.dp)) {
                        Icon(Icons.Outlined.AddPhotoAlternate,null,Modifier.size(24.dp));Spacer(Modifier.width(8.dp));Text("添加图片")
                    }
                    CompactChoice(composeMode(mode),listOf("queue" to "保持排队","steer" to "优先插话"),{mode=it},Modifier.fillMaxWidth())
                }
            }
            if(files.isNotEmpty() || importing) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal=12.dp),horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                files.forEach {f->key(f.id){SelectedImage(repo,s,w.id,f)}}
                if(importing) CircularProgressIndicator(Modifier.padding(12.dp).size(20.dp),strokeWidth=2.dp)
            }
            Row(Modifier.fillMaxWidth().padding(horizontal=6.dp,vertical=5.dp),verticalAlignment=Alignment.CenterVertically) {
                GlyphButton(if(extra) Icons.Outlined.Close else Icons.Outlined.Add,"更多发送选项",{if(!extra) {keyboard?.hide();focus.clearFocus()};extra=!extra})
                OutlinedTextField(text,{if(it.length<=16000) {text=it;repo.saveDraft(w.id,it)}},Modifier.weight(1f).heightIn(min=48.dp,max=156.dp).onFocusChanged {if(it.isFocused)extra=false},placeholder={Text("发消息…")},maxLines=5,shape=RoundedCornerShape(20.dp))
                IconButton(onClick={
                    if(repo.send(w.id,text,mode,task=false,project="")) {text="";extra=false;keyboard?.hide();scope.launch {list.scrollToItem(0)}
                        if(android.os.Build.VERSION.SDK_INT>=33 && androidx.core.content.ContextCompat.checkSelfPermission(context,android.Manifest.permission.POST_NOTIFICATIONS)!=android.content.pm.PackageManager.PERMISSION_GRANTED) notifications.launch(android.Manifest.permission.POST_NOTIFICATIONS)
                    }
                },enabled=s.writable && !importing && (text.isNotBlank() || files.isNotEmpty()),modifier=Modifier.padding(start=3.dp).size(48.dp).clip(CircleShape).background(if(s.writable) WarmYellow else fc.line)) {Icon(Icons.Outlined.ArrowUpward,"发送",tint=fc.ink)}
            }
        }
    }
    if(problem.isNotBlank()) AlertDialog(onDismissRequest={problem=""},title={Text("未能完成")},text={Text(problem)},confirmButton={TextButton({problem=""}) {Text("知道了")}})
}

@OptIn(ExperimentalFoundationApi::class)
@Composable internal fun MessageCard(repo: HubRepository,s: HubUiState,worker: String,entry: MessageEntry,copy:()->Unit,device:String=s.selected,error:(String)->Unit) {
    var expanded by rememberSaveable(entry.id) {mutableStateOf(false)}
    val target=remember(s.writable,s.device,s.activeWorker,s.account,s.sessionId,s.deliveries,device,worker,entry){queueTarget(s,device,worker,entry)}
    var menuOpen by remember(target){mutableStateOf(false)}
    var acting by remember(entry.id,device,s.account){mutableStateOf(false)}
    val context=LocalContext.current
    val scope=rememberCoroutineScope()
    val choose by rememberUpdatedState<(String)->Unit> { intent->
        menuOpen=false
        if(target!=null&&!acting){
            acting=true
            scope.launch {
                try{val msg=repo.controlQueued(target,intent);android.widget.Toast.makeText(context,msg,android.widget.Toast.LENGTH_SHORT).show()}
                catch(e:kotlinx.coroutines.CancellationException){throw e}
                catch(e:Exception){error(safeError(e))}
                finally{acting=false}
            }
        }
    }
    val selection=remember(target){target?.let{QueueSelection(it.canSteer){action->choose(action)}}}
    Column(Modifier.fillMaxWidth(),horizontalAlignment=if(entry.human) Alignment.End else Alignment.Start) {
        if(entry.time>0) Text(if(entry.human) "我 · ${timeLabel(entry.time)}" else timeLabel(entry.time),color=fc.faint,style=MaterialTheme.typography.bodySmall,modifier=Modifier.padding(bottom=7.dp))
        // Decorative only: a Surface around the selectable AndroidView made the
        // expand/collapse button ignore real pointer taps on the USB test phone.
        Box(Modifier.fillMaxWidth(if(entry.human) .92f else 1f).background(if(entry.human) fc.tint else fc.paper,
            RoundedCornerShape(if(entry.human)16.dp else 4.dp,if(entry.human)4.dp else 16.dp,16.dp,16.dp))) {
            Column(Modifier.padding(14.dp)) {
                val rawContent=if(expanded || entry.text.length<=2400) entry.text else entry.text.take(2400)+"…"
                val frames=if(!entry.human)controlImageMarker.findAll(rawContent).map{it.groupValues[1]}.distinct().take(4).toList()else emptyList()
                val content=if(frames.isNotEmpty())controlImageMarker.replace(rawContent,"").trim()else rawContent
                if(content.isNotBlank()) {
                    if(entry.human && !content.contains("](") && !content.contains("][")) ChatBodyText(content,s.chatFont,queueSelection=selection)
                    else if(!entry.human && entry.kind=="receipt") Text(content,color=fc.secondary)
                    else NativeMarkdown(content,Modifier.fillMaxWidth(),s.chatFont,ViewerSource(s.account,device,worker),selection)
                }
                if(entry.text.length>2400) TextButton({expanded=!expanded}) {Text(if(expanded) "收起" else "展开全文")}
                if(!entry.full && !entry.progressOnly) TextButton({repo.fullReply(entry,worker,device)}) {Text("读取完整结果")}
                JSONArray(entry.attachments).objects().forEach {a->
                    key(a.str("id")) {InlineChatImage(repo,s,worker,device=device,attachment=a,modifier=Modifier.padding(vertical=5.dp),
                        onQueueLongClick=if(target!=null&&!acting) ({menuOpen=true}) else null)}
                }
                frames.forEach {op->key(op){PhoneControlChatImage(op,device,s.sessionId,s.endpoint)}}
                if(!entry.human && entry.kind!="receipt" && content.isNotBlank()) Row(verticalAlignment=Alignment.CenterVertically) {
                    val status=messageStatusLabel(entry)
                    if(status.isNotBlank()) Text(status,Modifier.weight(1f),style=MaterialTheme.typography.bodySmall,color=if(entry.state=="failed") fc.danger else fc.secondary) else Spacer(Modifier.weight(1f))
                    IconButton(copy,Modifier.size(36.dp)) {Icon(Icons.Outlined.ContentCopy,"复制消息",Modifier.size(16.dp),fc.faint)}
                }
            }
        }
        if(target!=null) Box {
            Text(if(acting)"处理中" else if(target.canSteer)"排队中 ···" else "优先插话 ···",
                Modifier.combinedClickable(enabled=!acting,role=androidx.compose.ui.semantics.Role.Button,onLongClick={menuOpen=true},onClick={menuOpen=true}).padding(horizontal=4.dp,vertical=7.dp),
                color=fc.secondary,style=MaterialTheme.typography.bodySmall)
            DropdownMenu(expanded=menuOpen,onDismissRequest={menuOpen=false}){
                if(target.canSteer)DropdownMenuItem(text={Text("转为插话")},onClick={choose("steer")})
                DropdownMenuItem(text={Text("取消排队",color=fc.danger)},onClick={choose("cancel")})
            }
        } else if(entry.human) messageStatusLabel(entry).takeIf {it.isNotBlank()}?.let {Text(it,Modifier.padding(top=5.dp),color=fc.secondary,style=MaterialTheme.typography.bodySmall)}
    }
}
