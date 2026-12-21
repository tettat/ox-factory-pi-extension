package cn.oxfactory.mobile.preview

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import androidx.compose.animation.*
import androidx.compose.animation.core.tween
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.graphics.toArgb
import androidx.core.view.WindowCompat
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.*

val WarmYellow=Color(0xFFF2CD67)
val LocalAvatarFiles=staticCompositionLocalOf<Map<String,String>> {emptyMap()}
fun timeLabel(time: Long): String = if(time==0L) "" else SimpleDateFormat(if(System.currentTimeMillis()-time<86400000) "HH:mm" else "MM/dd",Locale.getDefault()).format(Date(time))
fun deliveryLabel(phase: String) = when(phase) { "preparing"->"准备发送"; "submitting"->"发送中"; "accepted"->"发送中"; "delivered"->"已送达"; "uncertain"->"发送未确认"; "failed"->"发送失败"; "upload_failed"->"图片上传中断"; else->"" }

@OptIn(ExperimentalMaterial3Api::class)
@Composable fun NativeFactoryApp(repo: HubRepository) {
    val s by repo.state.collectAsStateWithLifecycle()
    FactoryShell(repo,s)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable internal fun FactoryShell(repo: HubRepository,s: HubUiState) {
    var tab by rememberSaveable { mutableIntStateOf(0) }
    var sheet by rememberSaveable { mutableStateOf("") }; var login by rememberSaveable { mutableStateOf(false) }
    var mailbox by rememberSaveable(s.account,s.selected,s.activeWorker) {mutableStateOf(false)}
    var project by remember { mutableStateOf<JSONObject?>(null) }; var projectLoading by remember { mutableStateOf(false) }
    LaunchedEffect(s.account,s.selected,s.activeWorker) {if(sheet in listOf("workerMenu","attention")||sheet=="voiceBubble"&&s.activeWorker.isNotBlank())sheet=""}
    val target=SessionTarget.from(s)
    val sessions=remember(target){repo.sessionsFor(target)}
    val scopeKey=remember(target){digest(listOf(target.account,target.device,target.login).joinToString(":"))}
    var route by rememberSaveable(scopeKey){mutableStateOf("")};var origin by rememberSaveable(scopeKey){mutableStateOf("")}
    var directory by rememberSaveable(scopeKey){mutableStateOf(false)}
    val path=route.takeIf{it.startsWith("$scopeKey:") && s.authenticated && s.device?.role=="owner"}?.substringAfter(':').orEmpty()
    val activeSession=path.substringAfterLast('/');val sessionScope=key(scopeKey,s.authenticated,s.device?.role){rememberCoroutineScope()}
    var forkBusy by remember(scopeKey,s.activeWorker){mutableStateOf(false)}
    val openSession:(String)->Unit={id->if(path.isEmpty()){origin=s.activeWorker;if(origin.isNotEmpty())repo.closeWorker()};route="$scopeKey:"+listOf(path,id).filter{it.isNotEmpty()}.joinToString("/");sheet=""}
    // Do not replace a live chat, editor, approval, desktop session or upload.
    SideEffect { repo.switchWindow(tab==0 && sheet.isBlank() && !login && !directory && path.isBlank() && !mailbox && !forkBusy && project==null && !projectLoading && s.activeWorker.isBlank()) }
    val exitSession:()->Unit={if('/' in path){route="$scopeKey:"+path.substringBeforeLast('/')}else{route="";val w=origin;origin="";if(w.isNotEmpty())repo.openWorker(w) else directory=true}}
    val snackbar=remember { SnackbarHostState() }; val scope=rememberCoroutineScope()
    BackHandler(login && s.hasCache) {login=false}
    LaunchedEffect(s.error) { if(s.error.isNotBlank()) { snackbar.showSnackbar(s.error); repo.dismissError() } }
    FactoryTheme(s.theme) { CompositionLocalProvider(LocalReduceLoadingMotion provides s.reduceMotion,LocalAvatarFiles provides s.avatarFiles) {
        val activity=LocalContext.current as? android.app.Activity
        val colors=fc
        SideEffect { activity?.window?.let { window ->
            window.statusBarColor=colors.canvas.toArgb();window.navigationBarColor=colors.paper.toArgb()
            WindowCompat.getInsetsController(window,window.decorView).apply {isAppearanceLightStatusBars=!colors.dark;isAppearanceLightNavigationBars=!colors.dark}
        } }
        ChatImageHost(s.account) { Surface(Modifier.fillMaxSize(),color=fc.canvas) {
            if(!s.ready) Box(Modifier.fillMaxSize(),contentAlignment=Alignment.Center) { CircularProgressIndicator() }
            else if((!s.authenticated && !s.hasCache) || login) LoginPage(s,repo) { login=false }
            else {
                val worker=s.workers.find { it.id==s.activeWorker }
                BackHandler(activeSession.isNotEmpty() || worker!=null || sheet.isNotEmpty() || project!=null) { when { activeSession.isNotEmpty()->exitSession(); sheet=="attention"->sheet="workerMenu"; sheet.isNotEmpty()->sheet=""; project!=null->project=null; mailbox->mailbox=false; else->repo.closeWorker() } }
                Scaffold(containerColor=fc.canvas,snackbarHost={ FactoryFeedbackHost(snackbar,worker!=null || sheet in listOf("chatFont","deviceTools","phoneControl")) },
                    contentWindowInsets=WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal+WindowInsetsSides.Top),
                    topBar={ if(activeSession.isEmpty() && worker==null && sheet !in listOf("chatFont","deviceTools","phoneControl","voiceBubble","mirror")) LiveHeader(listOf("员工","概览","用量","设置")[tab],s,{sheet="devices"},{repo.refresh()},{sheet="outbox"}) },
                    bottomBar={ if(activeSession.isEmpty() && worker==null && sheet !in listOf("chatFont","deviceTools","phoneControl","voiceBubble","mirror")) NavigationBar(containerColor=fc.paper,tonalElevation=0.dp) {
                        val icons=listOf(Icons.Outlined.People,Icons.Outlined.SpaceDashboard,Icons.Outlined.BarChart,Icons.Outlined.Settings)
                        listOf("员工","概览","用量","设置").forEachIndexed { i,label -> NavigationBarItem(selected=tab==i,onClick={tab=i},icon={Icon(icons[i],label)},label={Text(label)},colors=NavigationBarItemDefaults.colors(indicatorColor=WarmYellow,selectedIconColor=Color(0xFF234D72))) }
                    } }) { padding ->
                    Box(Modifier.fillMaxSize().padding(padding)) {
                        if(activeSession.isNotEmpty())key(scopeKey,activeSession){DesktopSessionChat(sessions,s,activeSession,exitSession,openSession)}
                        else if(sheet=="voiceBubble") cn.oxfactory.mobile.preview.voice.VoiceBubblePage {sheet=""}
                        else if(sheet=="mirror") androidx.compose.runtime.key(s.account,s.selected){MirrorPage(repo.deviceToolApi(),s.selected){sheet=""}}
                        else if(sheet=="phoneControl") PhoneControlPage {sheet=""}
                        else if(sheet=="deviceTools") DeviceToolsPage {sheet=""}
                        else if(sheet=="chatFont") ChatFontPage(s.chatFont,repo::chatFont,{sheet=""})
                        else if(worker!=null && mailbox) {
                            LaunchedEffect(s.account,s.selected,worker.id,s.history.visit){repo.openMailbox()}
                            LiveMailbox(s,worker,{mailbox=false})
                        }
                        else if(worker!=null) LiveChat(repo,s,worker,{repo.closeWorker()},{sheet=if(sheet in listOf("workerMenu","attention"))"" else "workerMenu"},{sheet="outbox"}) {
                            WorkerOverflowMenu(repo,s,worker,sheet,{sheet=""},{sheet="attention"},{sheet="workerMenu"},{sheet="";mailbox=true},forkBusy){
                                if (!forkBusy) {
                                    forkBusy = true
                                    sessionScope.launch {
                                        try {
                                            val reason = sessionAccess(s)
                                            if (reason.isNotEmpty()) {
                                                sheet = ""
                                                snackbar.showSnackbar(reason)
                                                return@launch
                                            }
                                            val id = sessions.branchFromWorker(worker.id)
                                            if (repo.state.value.activeWorker == worker.id &&
                                                SessionTarget.from(repo.state.value) == target && sheet == "workerMenu") {
                                                openSession(id)
                                            } else snackbar.showSnackbar("已创建，可在会话列表中查看")
                                        } catch (e: Exception) {
                                            val message = sessionError(e)
                                            if (sheet == "workerMenu" && repo.state.value.activeWorker == worker.id) sheet = ""
                                            snackbar.showSnackbar(message)
                                        } finally { forkBusy = false }
                                    }
                                }
                            }
                        }
                        else when(tab) {
                            0->Column(Modifier.fillMaxSize()){
                                if (s.device?.role == "owner") CompactChoice(
                                    if (directory) "sessions" else "workers", listOf("workers" to "员工", "sessions" to "会话"),
                                    { directory = it == "sessions" }, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)
                                )
                                if(directory&&s.device?.role=="owner")key(scopeKey,s.authenticated){SessionsDirectory(sessions,s,openSession)} else LiveWorkers(s,repo)
                            }
                            1->LiveOverview(s,{repo.openWorker(it)},{sheet="outbox"},{ id -> scope.launch { projectLoading=true; try { project=repo.project(id).obj("project") } catch(e:Exception) { snackbar.showSnackbar(safeError(e)) } finally { projectLoading=false } } })
                            2->LiveUsage(repo,s)
                            3->LiveSettings(repo,s,{login=true},{sheet="clear"},{sheet="chatFont"},{sheet="deviceTools"},{sheet="phoneControl"},{sheet="voiceBubble"},{sheet="mirror"})
                        }
                        if(projectLoading) Box(Modifier.fillMaxSize().background(fc.canvas.copy(alpha=.8f)),contentAlignment=Alignment.Center) { CircularProgressIndicator() }
                    }
                }
                if(sheet in listOf("devices","outbox")) ModalBottomSheet(onDismissRequest={sheet=""},containerColor=fc.paper) {
                    when(sheet) {
                        "devices"->Column(Modifier.padding(bottom=24.dp)) {
                            SectionTitle("切换工厂")
                            s.devices.forEach { d -> RowAction(Icons.Outlined.Computer,d.name,if(d.online) "在线" else "离线",onClick={repo.selectDevice(d.id);sheet=""},trailing={ if(d.id==s.selected) Icon(Icons.Outlined.Check,null,tint=fc.accent) }) }
                            TextButton(onClick={sheet="";login=true},modifier=Modifier.padding(horizontal=12.dp)) { Text("连接其他中转") }
                        }
                        "outbox"->LiveOutbox(repo,s,{sheet=""})
                    }
                }
                if(sheet=="clear") AlertDialog(onDismissRequest={sheet=""},title={Text("清除聊天缓存？")},text={Text("清除当前账号的消息和已缓存图片。草稿、待发附件和发送记录会保留，不影响电脑端。")},confirmButton={TextButton({repo.clearCache();sheet=""}) {Text("清除")}},dismissButton={TextButton({sheet=""}) {Text("取消")}})
                if(project!=null) ModalBottomSheet(onDismissRequest={project=null},containerColor=fc.paper) { ProjectSheet(repo,project!!,{scope.launch {snackbar.showSnackbar(it)}}) }
                val pendingApproval = s.activeApproval()
                if (pendingApproval != null && s.device != null) {
                    val busy = pendingApproval.requestId in s.resolvingApprovals
                    var overdue by remember(pendingApproval.requestId,busy){mutableStateOf(false)}
                    LaunchedEffect(pendingApproval.requestId,busy){if(busy){kotlinx.coroutines.delay(2200);overdue=true}}
                    val devId = s.device!!.id
                    val devName = s.device!!.name
                    AlertDialog(
                        onDismissRequest = {},
                        title = { Text(pendingApproval.label, style = MaterialTheme.typography.titleMedium) },
                        text = {
                            Column(
                                verticalArrangement = Arrangement.spacedBy(10.dp),
                                modifier = Modifier.verticalScroll(rememberScrollState())
                            ) {
                                Text("来自电脑：$devName", color = fc.secondary, style = MaterialTheme.typography.bodySmall)
                                if (pendingApproval.detail.isNotBlank()) {
                                    Surface(color = fc.canvas, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                                        Text(
                                            pendingApproval.detail,
                                            style = MaterialTheme.typography.bodyMedium,
                                            modifier = Modifier.padding(10.dp)
                                        )
                                    }
                                }
                                if (pendingApproval.capabilities.isNotEmpty()) {
                                    Text(
                                        "权限范围：${pendingApproval.capabilities.joinToString("、")}",
                                        color = fc.secondary,
                                        style = MaterialTheme.typography.bodySmall
                                    )
                                }
                                Text(
                                    if(overdue)"正在等待电脑确认，不用在电脑上重复点击。" else "本次决定同步给电脑，也可直接在电脑处理。",
                                    color = fc.secondary,
                                    style = MaterialTheme.typography.bodySmall
                                )
                            }
                        },
                        confirmButton = {
                            Button(
                                enabled = !busy,
                                onClick = {
                                    repo.replyDesktopApproval(devId, pendingApproval.requestId, allow = true) { msg ->
                                        if (msg.isNotBlank()) scope.launch { snackbar.showSnackbar(msg) }
                                    }
                                }
                            ) { Text(if (busy) "等待回执…" else "允许") }
                        },
                        dismissButton = {
                            TextButton(
                                enabled = !busy,
                                onClick = {
                                    repo.replyDesktopApproval(devId, pendingApproval.requestId, allow = false) { msg ->
                                        if (msg.isNotBlank()) scope.launch { snackbar.showSnackbar(msg) }
                                    }
                                }
                            ) { Text("拒绝") }
                        }
                    )
                }
            }
        }
    } } }
}

/** Anchored beside the chat's three-dot button, not an unrelated bottom sheet.
 * Every dismissal clears both levels; no hidden sheet can intercept the next tap. */
@Composable private fun WorkerOverflowMenu(repo:HubRepository,s:HubUiState,w:HubWorker,level:String,
    dismiss:()->Unit,attention:()->Unit,back:()->Unit,mailbox:()->Unit,forkBusy:Boolean,fork:()->Unit) {
    val config=LocalConfiguration.current
    val width=(config.screenWidthDp-32).coerceIn(180,if(level=="attention")320 else 232).dp
    val height=(config.screenHeightDp-150).coerceIn(180,560).dp
    DropdownMenu(expanded=level in listOf("workerMenu","attention"),onDismissRequest=dismiss,
        modifier=Modifier.width(width),containerColor=fc.paper) {
        if(level=="attention") Column(Modifier.heightIn(max=height)) {
            Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
                GlyphButton(Icons.Outlined.ArrowBack,"返回员工菜单",back)
                Text("关注设置",Modifier.weight(1f),style=MaterialTheme.typography.titleMedium)
                GlyphButton(Icons.Outlined.Close,"关闭员工菜单",dismiss)
            }
            Box(Modifier.heightIn(max=height-48.dp)) {AttentionSheet(repo,s,w,compact=config.orientation==android.content.res.Configuration.ORIENTATION_LANDSCAPE)}
        } else {
            if (s.device?.role == "owner") DropdownMenuItem(
                text = { Column {
                    Text(if (forkBusy) "创建中…" else "独立提问")
                    Text("带入近期公开对话，不打扰员工", style = MaterialTheme.typography.bodySmall, color = fc.secondary)
                } },
                leadingIcon = { Icon(Icons.Outlined.ChatBubbleOutline, null) },
                enabled = !forkBusy, onClick = fork
            )
            DropdownMenuItem(text={Text("消息盒子")},leadingIcon={Icon(Icons.Outlined.Inbox,null)},onClick=mailbox)
            DropdownMenuItem(text={Text("关注设置")},leadingIcon={Icon(Icons.Outlined.Tune,null)},onClick=attention)
        }
    }
}

@Composable private fun LiveHeader(title: String,s: HubUiState,onDevice:()->Unit,onRefresh:()->Unit,onOutbox:()->Unit) {
    Row(Modifier.statusBarsPadding().fillMaxWidth().heightIn(min=60.dp).padding(start=20.dp,end=4.dp),verticalAlignment=Alignment.CenterVertically) {
        Text(title,style=MaterialTheme.typography.titleLarge,maxLines=1)
        Spacer(Modifier.width(8.dp))
        TextButton(onDevice,modifier=Modifier.weight(1f),contentPadding=PaddingValues(horizontal=8.dp)) { Text(s.device?.name ?: "工厂",maxLines=1,overflow=TextOverflow.Ellipsis,modifier=Modifier.weight(1f,false).widthIn(max=128.dp)); Icon(Icons.Outlined.ExpandMore,null,Modifier.size(18.dp)) }
        if(s.refreshing) TinyRefresh() else GlyphButton(Icons.Outlined.Refresh,"刷新",onRefresh)
        BadgedBox(badge={ if(s.deliveries.any { it.pending || it.phase=="uncertain" }) Badge(containerColor=WarmYellow,contentColor=Color(0xFF234D72)) { Text(s.deliveries.count {it.pending||it.phase=="uncertain"}.toString()) } }) { GlyphButton(Icons.Outlined.Outbox,"发送记录",onOutbox) }
    }
}

@Composable fun HubAvatar(worker: HubWorker, size: Dp=48.dp) {
    val path=LocalAvatarFiles.current[worker.id]
    var bitmap by remember(path) {mutableStateOf<ImageBitmap?>(null)}
    LaunchedEffect(path) {
        bitmap=withContext(Dispatchers.IO) {path?.let {runCatching {decodeAvatarFile(it)?.asImageBitmap()}.getOrNull()}}
    }
    Box(Modifier.size(size).clip(RoundedCornerShape(15.dp)).background(fc.tint),contentAlignment=Alignment.Center) {
        if(bitmap!=null) Image(bitmap!!,"${worker.name}的头像",Modifier.fillMaxSize(),contentScale=ContentScale.Crop)
        else {Icon(Icons.Outlined.Person,null,Modifier.size(size*.7f),fc.accent.copy(alpha=.25f));Text(worker.name.take(1),style=MaterialTheme.typography.titleMedium,color=fc.accent)}
        if(worker.busy) Box(Modifier.align(Alignment.BottomEnd).padding(3.dp).size(7.dp).background(WarmYellow,CircleShape))
    }
}
@Composable private fun WorkerRow(w: HubWorker,onClick:()->Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick=onClick).padding(horizontal=20.dp,vertical=13.dp).alpha(if(w.effective=="follow") 1f else .65f),verticalAlignment=Alignment.CenterVertically) {
        HubAvatar(w)
        Column(Modifier.weight(1f).padding(start=12.dp,end=8.dp)) {
            Row(verticalAlignment=Alignment.CenterVertically) {
                Text(w.name,Modifier.weight(1f,false),maxLines=1,overflow=TextOverflow.Ellipsis,style=MaterialTheme.typography.titleMedium)
                if(w.effective!="follow") Icon(Icons.Outlined.NotificationsOff,null,Modifier.padding(start=5.dp).size(14.dp),fc.secondary)
            }
            Text(w.preview.ifBlank { listOf(w.role,w.manager?.let { "直属 $it" }).filterNot { it.isNullOrBlank() }.joinToString(" · ") },maxLines=1,overflow=TextOverflow.Ellipsis,color=fc.secondary,style=MaterialTheme.typography.bodyMedium)
        }
        Column(horizontalAlignment=Alignment.End,verticalArrangement=Arrangement.spacedBy(7.dp)) {
            Text(if(w.busy) "工作中" else timeLabel(w.activity),style=MaterialTheme.typography.bodySmall,color=if(w.busy) fc.accent else fc.faint)
            if(w.unread>0) Badge(containerColor=fc.accent) { Text(if(w.unread>99) "99+" else "${w.unread}") }
        }
    }
}
@Composable private fun LiveWorkers(s: HubUiState,repo: HubRepository) {
    var query by rememberSaveable { mutableStateOf("") }; var filter by rememberSaveable {mutableIntStateOf(0)}
    var sort by rememberSaveable {mutableIntStateOf(0)}; var sortMenu by remember {mutableStateOf(false)}; var expanded by rememberSaveable {mutableStateOf(false)}
    val matched=remember(s.workers,query,filter,sort) { s.workers.filter { (query.isBlank() || "${it.name} ${it.role} ${it.manager}".contains(query.trim(),true)) && (filter!=1 || it.unread>0) && (filter!=2 || it.effective=="follow") }.let { list -> when(sort) {1->list.sortedBy {it.name};2->list.sortedByDescending {it.tokens};else->list.sortedByDescending {it.activity}} } }
    Column {
        Row(Modifier.padding(horizontal=16.dp),verticalAlignment=Alignment.CenterVertically) {
            OutlinedTextField(query,{query=it},Modifier.weight(1f),placeholder={Text("找员工")},leadingIcon={Icon(Icons.Outlined.Search,null)},singleLine=true,shape=RoundedCornerShape(16.dp))
            Box { GlyphButton(Icons.Outlined.Sort,"员工排序",{sortMenu=true}); DropdownMenu(sortMenu,{sortMenu=false}) { listOf("最近消息","名称","今日用量").forEachIndexed {i,label->DropdownMenuItem(text={Text(label)},onClick={sort=i;sortMenu=false})} } }
        }
        Row(Modifier.padding(horizontal=20.dp,vertical=12.dp),verticalAlignment=Alignment.CenterVertically) {
            CompactChoice(filter.toString(),listOf("0" to "全部","1" to "未读","2" to "关注"),{filter=it.toInt()},Modifier.weight(1f))
            Text("${matched.size}",Modifier.padding(start=16.dp),color=fc.secondary,style=MaterialTheme.typography.labelMedium)
        }
        if(!s.authenticated || s.device?.online!=true) Text(if(s.loginRequired) "登录已到期 · 在设置中重新连接" else "暂未连接 · 显示已保存内容",Modifier.padding(horizontal=20.dp,vertical=4.dp),color=fc.secondary,style=MaterialTheme.typography.bodySmall)
        LazyColumn(Modifier.fillMaxSize(),contentPadding=PaddingValues(bottom=12.dp)) {
            items(matched.filter {it.effective!="collapse"},key={it.id}) { w-> WorkerRow(w) {repo.openWorker(w.id)}; Hairline(Modifier.padding(start=80.dp,end=20.dp)) }
            val collapsed=matched.filter {it.effective=="collapse"}
            if(collapsed.isNotEmpty()) { item { TextButton({expanded=!expanded},Modifier.fillMaxWidth()) {Icon(if(expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,null);Text("折叠员工 · ${collapsed.size}") } }; if(expanded) items(collapsed,key={it.id}) {w->WorkerRow(w) {repo.openWorker(w.id)}} }
            if(matched.isEmpty()) item {EmptyState("没有匹配的员工",if(s.workers.isEmpty()) "确认工厂电脑已连接到此中转" else "试试其他名称或筛选")}
        }
    }
}

@Composable private fun LoginPage(s: HubUiState,repo: HubRepository,onDone:()->Unit) {
    var endpoint by remember(s.endpoint) { mutableStateOf(s.endpoint) }; var password by remember { mutableStateOf("") }
    var realtime by remember(s.realtimeEnabled) {mutableStateOf(s.realtimeEnabled)}
    var waiting by remember { mutableStateOf(false) }
    var connection by remember {mutableStateOf<kotlinx.coroutines.Job?>(null)}
    val passwordFocus=remember {FocusRequester()}
    val focus=LocalFocusManager.current
    val keyboard=LocalSoftwareKeyboardController.current
    var scanNote by remember { mutableStateOf("") }
    val scan=rememberLauncherForActivityResult(ScanContract()) { result ->
        val raw=result.contents
        if(raw!=null){
            val origin=parseDesktopQr(raw)
            if(origin==null) scanNote="不是受支持的局域网工厂地址。"
            else {endpoint=origin;password="";realtime=origin==HOME_LAN_HTTP_ORIGIN;scanNote="请核对电脑上的地址，再点连接。"}
        } else if(result.originalIntent?.getBooleanExtra("MISSING_CAMERA_PERMISSION",false)==true)scanNote="未获得相机权限，仍可手动连接。"
    }
    DisposableEffect(Unit) {onDispose {connection?.cancel()}}
    Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal=28.dp,vertical=32.dp)) {
        Image(painterResource(R.drawable.app_icon),null,Modifier.size(88.dp).clip(RoundedCornerShape(24.dp)))
        Text("工厂，随身带。",Modifier.padding(top=24.dp),style=MaterialTheme.typography.headlineMedium)
        TextButton({scan.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setPrompt("扫描电脑工作台上的连接码").setBeepEnabled(false).setBarcodeImageEnabled(false))},enabled=!waiting) {
            Icon(Icons.Outlined.QrCodeScanner,null);Spacer(Modifier.width(8.dp));Text("扫描电脑连接码")
        }
        if(scanNote.isNotBlank()) Text(scanNote,Modifier.padding(bottom=8.dp),style=MaterialTheme.typography.bodySmall,color=fc.secondary)
        OutlinedTextField(endpoint,{endpoint=it;password=""},Modifier.fillMaxWidth(),enabled=!waiting,label={Text("中转地址")},singleLine=true,shape=RoundedCornerShape(14.dp),
            keyboardOptions=HubEndpointKeyboardOptions,keyboardActions=KeyboardActions(onNext={passwordFocus.requestFocus()}))
        Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
            TextButton({endpoint=HOME_LAN_HTTP_ORIGIN;realtime=false;password=""},enabled=!waiting) {Text("家中普通")}
            TextButton({endpoint=HOME_LAN_HTTP_ORIGIN;realtime=true;password=""},enabled=!waiting) {Text("家中极速")}
        }
        if(endpoint.trimEnd('/')==CLOUD_LINK)Text("公网极速 · 实时连接，不可用时自动切回 HTTPS",style=MaterialTheme.typography.bodySmall,color=fc.secondary)
        if(endpoint==HOME_LAN_HTTP_ORIGIN)Text(if(realtime)"极速 · WebSocket 实时连接" else "普通 · HTTP 连接",style=MaterialTheme.typography.bodySmall,color=fc.secondary,modifier=Modifier.padding(bottom=8.dp))
        OutlinedTextField(password,{password=it},Modifier.fillMaxWidth().focusRequester(passwordFocus),enabled=!waiting,label={Text("配对密码（首次连接）")},singleLine=true,visualTransformation=PasswordVisualTransformation(),shape=RoundedCornerShape(14.dp),
            keyboardOptions=HubPasswordKeyboardOptions,keyboardActions=KeyboardActions(onDone={keyboard?.hide();focus.clearFocus()}))
        Button({waiting=true;connection=repo.login(endpoint,password,realtime) {success->waiting=false;if(success) {password="";onDone()}}},Modifier.fillMaxWidth().padding(top=24.dp).height(52.dp),enabled=!waiting && endpoint.isNotBlank(),shape=RoundedCornerShape(14.dp)) {
            if(waiting) CircularProgressIndicator(Modifier.size(20.dp),color=fc.onAccent,strokeWidth=2.dp) else Text("连接工厂")
        }
        if(s.error.isNotBlank()) Text(s.error,Modifier.padding(top=12.dp),color=fc.danger,style=MaterialTheme.typography.bodyMedium)
        Text("已配对入口可直接连接。",Modifier.padding(top=20.dp),style=MaterialTheme.typography.bodySmall,color=fc.secondary)
        if(s.hasCache) TextButton(onDone,Modifier.align(Alignment.CenterHorizontally)) {Text("返回已保存内容")}
    }
}

@Composable private fun LiveSettings(repo: HubRepository,s: HubUiState,connect:()->Unit,clear:()->Unit,font:()->Unit,deviceTools:()->Unit,phoneControl:()->Unit,voiceBubble:()->Unit,mirror:()->Unit) {
    var confirmLogout by remember {mutableStateOf(false)}
    val quotaLine=when(s.linkBudget){2->"保护发送";1->"减少预读";else->"正常"}
    var about by remember {mutableStateOf(false)}
    LazyColumn(contentPadding=PaddingValues(20.dp),verticalArrangement=Arrangement.spacedBy(20.dp)) {
        item {CardGroup {RowAction(Icons.Outlined.Link,"连接与设备",if(!s.authenticated) "未登录" else if(s.realtimeConnected)"极速已连接" else if(s.realtimeEnabled)"普通通道" else "已登录",subtitle=if(s.authenticated && s.endpoint==CLOUD_LINK && s.linkUnits>=0) "CF · 今日 Hub 估算 ${s.linkUnits} 次 · $quotaLine" else runCatching {java.net.URI(s.endpoint).host}.getOrDefault(s.endpoint),onClick=connect);Hairline();RowAction(Icons.Outlined.Lock,"退出当前登录",onClick={confirmLogout=true})}}
        item {CardGroup {RowAction(Icons.Outlined.Palette,"深色模式",onClick={repo.theme(if(s.theme=="night") "paper" else "night")},trailing={Switch(s.theme=="night",{repo.theme(if(it) "night" else "paper")})});Hairline();RowAction(Icons.Outlined.TextFields,"聊天字体",s.chatFont.label,onClick=font);Hairline();RowAction(Icons.Outlined.Animation,"减少动态效果",onClick={repo.reduceMotion(!s.reduceMotion)},trailing={Switch(s.reduceMotion,repo::reduceMotion)})}}
        if(s.authenticated && (s.endpoint==HOME_LAN_HTTP_ORIGIN || s.autoRoute)) item {CardGroup {
            RowAction(Icons.Outlined.Link,"智能线路",subtitle="仅信任本次家中 Wi-Fi。员工列表空闲时优先局域网，离开或掉线切回已配对的公网。",onClick={repo.autoRoute(!s.autoRoute)},trailing={Switch(s.autoRoute,repo::autoRoute)})
        }}
        item {CardGroup {if(s.authenticated){RowAction(Icons.Outlined.Link,"电脑网页",onClick=mirror);Hairline()};RowAction(Icons.Outlined.BubbleChart,"语音接线球",onClick=voiceBubble);Hairline();RowAction(Icons.Outlined.PhoneAndroid,"手机工具",onClick=deviceTools);Hairline();RowAction(Icons.Outlined.TouchApp,"手机控制",onClick=phoneControl)}}
        item {CardGroup {RowAction(Icons.Outlined.Storage,"清除聊天缓存",subtitle="已读取的消息在本机持续保存",onClick=clear)}}
        item {CardGroup {RowAction(Icons.Outlined.Info,"关于牛马工厂",BuildConfig.VERSION_NAME,onClick={about=true})}}
    }
    if(confirmLogout) AlertDialog(onDismissRequest={confirmLogout=false},title={Text("退出当前登录？")},text={Text("只撤销此 App 的登录，不影响手机网页或电脑。已缓存内容仍保存在此手机私有存储，重新登录原账号后可见。")},confirmButton={TextButton({confirmLogout=false;repo.logout()}) {Text("退出")}},dismissButton={TextButton({confirmLogout=false}) {Text("取消")}})
    if(about) AlertDialog(onDismissRequest={about=false},title={Text("牛马工厂 ${BuildConfig.VERSION_NAME}")},text={Text("原生 Android · 暖纸蓝")},confirmButton={TextButton({about=false}) {Text("知道了")}})
}

@Composable private fun LiveOutbox(repo: HubRepository,s: HubUiState,onClose:()->Unit) {
    var selected by rememberSaveable(s.account) {mutableStateOf("")}
    val scoped=s.deliveries.filter {!it.hidden && it.account==s.account && (s.activeWorker.isBlank() || it.device==s.selected && it.worker==s.activeWorker)}
    val chosen=scoped.find {it.id==selected}
    if(chosen!=null) {LiveDeliveryConversation(repo,s,chosen,{selected=""});return}
    SectionTitle("发送记录")
    LazyColumn(Modifier.fillMaxWidth().heightIn(max=560.dp),contentPadding=PaddingValues(horizontal=20.dp,vertical=12.dp),verticalArrangement=Arrangement.spacedBy(16.dp)) {
        items(scoped,key={it.id}) { d -> Column(Modifier.fillMaxWidth().clickable {selected=d.id}) {
            Row {Text(s.devices.find {it.id==d.device}?.name.orEmpty()+" · "+d.worker,Modifier.weight(1f),maxLines=1,overflow=TextOverflow.Ellipsis,style=MaterialTheme.typography.labelLarge);Text(deliveryLabel(d.phase),color=if(d.phase in listOf("uncertain","failed")) fc.danger else fc.accent,style=MaterialTheme.typography.labelMedium)}
            Text(d.text.ifBlank {"图片消息"},maxLines=3,overflow=TextOverflow.Ellipsis,modifier=Modifier.padding(top=6.dp))

            if(d.phase in listOf("preparing","upload_failed")) deliveryUploadFraction(d)?.let {LinearProgressIndicator(progress={it},modifier=Modifier.fillMaxWidth().padding(top=8.dp))}
            if(d.phase in listOf("uncertain","failed","upload_failed")) Row {TextButton({repo.retryDelivery(d.id)}) {Text("重试")};TextButton({repo.dismissDelivery(d.id)}) {Text("移除")}}
            Text(timeLabel(d.created),style=MaterialTheme.typography.bodySmall,color=fc.faint);Hairline(Modifier.padding(top=8.dp))
        } }
        if(scoped.isEmpty()) item {Text("暂无发送记录",Modifier.padding(vertical=24.dp),color=fc.secondary)}
    }
}

@Composable private fun AttentionSheet(repo: HubRepository,s: HubUiState,w: HubWorker,compact:Boolean=false) {
    val key = s.selected to w.id
    val edit = s.attentionEdits[key]
    val owner = s.device?.role == "owner"
    val enabled = owner && s.writable && edit?.saving != true
    val selected = edit?.pendingMode ?: w.attention
    var managers by remember(key) { mutableStateOf(false) }
    LaunchedEffect(key, edit) {
        if (edit != null && edit.feedback.isNotBlank() && !edit.failed) {
            kotlinx.coroutines.delay(3000)
            repo.dismissAttentionFeedback(key, edit)
        }
    }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 20.dp)) {
        if (!compact) {
            SectionTitle(w.name)
            val subtitle = listOf(w.role, w.backend).filter { it.isNotBlank() }.joinToString(" · ")
            if (subtitle.isNotBlank()) Text(subtitle, Modifier.padding(horizontal = 20.dp), color = fc.secondary, style = MaterialTheme.typography.bodySmall)
        }
        val policy = attentionOptions[w.effective].orEmpty()
        val hint = when {
            !owner -> "仅所有者可修改"
            edit?.saving == true -> "保存中…"
            !s.writable -> "连接恢复后可修改"
            edit?.failed == true -> edit.feedback
            else -> listOfNotNull(edit?.feedback?.takeIf { it.isNotEmpty() }, "当前生效：" + policy).joinToString(" · ")
        }
        Text(hint, Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
            color = if (edit?.failed == true) fc.danger else fc.accent, style = MaterialTheme.typography.bodyMedium)
        Column(Modifier.selectableGroup()) {
            attentionOptions.forEach { (id, label) ->
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).selectable(
                    selected = selected == id, enabled = enabled, role = Role.RadioButton,
                    onClick = { repo.attention(w.id, "attention", id) }
                ).padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(selected == id, onClick = null, enabled = enabled || edit?.saving == true)
                    Text(label, Modifier.padding(start = 12.dp))
                }
            }
        }
        RowAction(Icons.Outlined.AccountTree, "直属负责人", w.manager ?: "用户", onClick = { if (enabled) managers = !managers })
        if (managers && enabled) {
            TextButton({ repo.attention(w.id, "manager", null); managers = false }, Modifier.padding(horizontal = 16.dp)) { Text("直属用户") }
            s.workers.filter { it.id != w.id }.forEach { candidate ->
                TextButton({ repo.attention(w.id, "manager", candidate.id); managers = false }, Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
                    Text(candidate.name, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}
