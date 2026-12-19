package cn.oxfactory.mobile.preview

import androidx.activity.compose.BackHandler
import androidx.compose.animation.*
import androidx.compose.animation.core.tween
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.*
import androidx.compose.ui.platform.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.style.*
import androidx.compose.ui.unit.*
import kotlinx.coroutines.launch

@Composable fun ChatPage(worker: Worker, draft: String, setDraft: (String) -> Unit, messages: List<DemoMessage>,
    listState: LazyListState, loading: Boolean, scenario: String, back: () -> Unit, profile: () -> Unit,
    refresh: () -> Unit, send: () -> Unit, attachment: () -> Unit) {
    var plus by rememberSaveable(worker.id) { mutableStateOf(false) }
    var expanded by rememberSaveable(worker.id) { mutableStateOf(false) }
    var reader by rememberSaveable { mutableStateOf(false) }
    val keyboard = LocalSoftwareKeyboardController.current
    val focus = LocalFocusManager.current
    val scope = rememberCoroutineScope()
    BackHandler(plus) { plus = false }
    LaunchedEffect(messages.size) {
        if (messages.isNotEmpty()) listState.animateScrollToItem(5 + messages.lastIndex)
    }
    Column(Modifier.fillMaxSize().background(if (reader) fc.paper else fc.canvas)) {
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).background(fc.canvas).padding(end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            GlyphButton(Icons.Outlined.ArrowBack, "返回员工", back)
            Avatar(worker.id, 32.dp)
            Column(Modifier.weight(1f).clickable(onClick = profile).padding(start = 10.dp, top = 6.dp, bottom = 6.dp)) {
                Text(worker.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium)
                Text(if (worker.busy) "进行中 · 示例" else "空闲 · 示例", style = MaterialTheme.typography.bodySmall, color = fc.secondary)
            }
            if (loading) TinyRefresh()
            else GlyphButton(if (reader) Icons.Outlined.Forum else Icons.Outlined.Subject,
                if (reader) "切换紧凑会话布局" else "切换安静阅读布局", { reader = !reader })
            GlyphButton(Icons.Outlined.MoreHoriz, "员工资料和关注设置", profile)
        }
        Hairline()
        Box(Modifier.weight(1f)) {
            LazyColumn(state = listState, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 18.dp, bottom = 14.dp),
                verticalArrangement = Arrangement.spacedBy(if (reader) 22.dp else 16.dp)) {
                item(key = "date") { Text("今天 14:30 · 示例对话", Modifier.fillMaxWidth(), textAlign = TextAlign.Center, style = MaterialTheme.typography.bodySmall, color = fc.faint) }
                item(key = "request") { Outgoing("把图片上传限制调到 50M，再检查一下手机端。", "", reader) }
                item(key = "answer") {
                    Column(Modifier.fillMaxWidth().then(if (reader) Modifier.padding(horizontal = 4.dp) else Modifier.clip(RoundedCornerShape(3.dp, 16.dp, 16.dp, 16.dp)).background(fc.paper).padding(16.dp))) {
                        if (reader) Text(worker.name, Modifier.padding(bottom = 8.dp), style = MaterialTheme.typography.labelMedium, color = fc.accent)
                        SelectionContainer {
                            Column {
                                Text("已完成检查", style = MaterialTheme.typography.titleMedium)
                                Text("单张图片上限为 50 MB。超过限制时，直接在附件旁提示，不打断正在输入的内容。", Modifier.padding(top = 8.dp), style = MaterialTheme.typography.bodyLarge)
                                Text("检查结果", Modifier.padding(top = 16.dp), style = MaterialTheme.typography.labelLarge)
                                Text("•  大图上传后仍能继续聊天\n•  返回列表，草稿和滚动位置保留\n•  长文件名不会挤掉操作按钮", Modifier.padding(top = 6.dp), style = MaterialTheme.typography.bodyMedium, color = fc.secondary)
                            }
                        }
                        Row(Modifier.fillMaxWidth().padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text("14:32", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = fc.faint)
                            GlyphButton(Icons.Outlined.Refresh, "刷新示例会话", refresh, fc.faint)
                        }
                    }
                }
                item(key = "long") {
                    Column(Modifier.fillMaxWidth().then(if (reader) Modifier.padding(horizontal = 4.dp) else Modifier.clip(RoundedCornerShape(16.dp)).background(fc.paper).padding(horizontal = 16.dp, vertical = 12.dp))) {
                        Text("验收记录", style = MaterialTheme.typography.labelLarge)
                        Text("包含较长的文件名、代码与说明。正文按需展开，列表只留摘要。", Modifier.padding(top = 6.dp), style = MaterialTheme.typography.bodyMedium, color = fc.secondary)
                        AnimatedVisibility(expanded, enter = expandVertically(tween(220)) + fadeIn(), exit = shrinkVertically(tween(180)) + fadeOut()) {
                            Column(Modifier.padding(top = 14.dp)) {
                                SelectionContainer { Text("这个段落用来检查真正很长的内容：我们不应该为了容纳它而缩小整页字号，也不应该把整个页面撑宽。长报告采用分段阅读，完整原文始终可达。\n\n文件名：mobile_factory_message_rendering_acceptance_report_20261101_final_review_with_long_filename.md", style = MaterialTheme.typography.bodyLarge) }
                                CodeSample()
                            }
                        }
                        TextButton(onClick = { expanded = !expanded }, contentPadding = PaddingValues(horizontal = 0.dp)) { Text(if (expanded) "收起" else "展开记录") }
                    }
                }
                item(key = "end") { Spacer(Modifier.height(1.dp)) }
                items(messages, key = { it.id }) { msg -> Outgoing(msg.text, if (msg.accepted) "演示已受理" else if (scenario == "normal") "演示发送中" else "本地待发送 · 演示", reader) }
            }
            val showDown by remember { derivedStateOf { listState.canScrollForward } }
            if (showDown) SmallFloatingActionButton(onClick = { scope.launch { listState.animateScrollToItem(listState.layoutInfo.totalItemsCount - 1) } },
                modifier = Modifier.align(Alignment.BottomEnd).padding(12.dp), containerColor = fc.paper, contentColor = fc.accent) {
                Icon(Icons.Outlined.ArrowDownward, "回到最新消息", Modifier.size(20.dp))
            }
        }
        Column(Modifier.background(fc.canvas)) {
            Hairline()
            Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 6.dp), verticalAlignment = Alignment.Bottom) {
                GlyphButton(if (plus) Icons.Outlined.Close else Icons.Outlined.Add, if (plus) "收起附件" else "展开附件", {
                    plus = !plus
                    if (plus) { keyboard?.hide(); focus.clearFocus() }
                })
                BasicTextField(draft, { if (it.length <= 20_000) setDraft(it) },
                    Modifier.weight(1f).heightIn(min = 44.dp, max = 132.dp).clip(RoundedCornerShape(13.dp)).background(fc.paper).padding(horizontal = 13.dp, vertical = 10.dp),
                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = fc.ink), maxLines = 5,
                    cursorBrush = SolidColor(fc.accent), decorationBox = {
                        if (draft.isEmpty()) Text("写消息 · 仅演示", style = MaterialTheme.typography.bodyLarge, color = fc.faint)
                        it()
                    })
                IconButton(onClick = { send(); plus = false; keyboard?.hide(); focus.clearFocus() }, enabled = validDraft(draft), modifier = Modifier.size(48.dp)) {
                    Box(Modifier.size(36.dp).clip(RoundedCornerShape(11.dp)).background(if (validDraft(draft)) fc.accent else fc.line), contentAlignment = Alignment.Center) {
                        Icon(Icons.Outlined.ArrowUpward, "发送演示消息", Modifier.size(20.dp), if (validDraft(draft)) fc.onAccent else fc.faint)
                    }
                }
            }
            AnimatedVisibility(plus, enter = expandVertically(tween(220)) + fadeIn(tween(160)), exit = shrinkVertically(tween(180)) + fadeOut(tween(100))) {
                Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, bottom = 18.dp, top = 8.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                    listOf(Icons.Outlined.Image to "图片", Icons.Outlined.AttachFile to "文件").forEach { (icon, name) ->
                        Column(Modifier.width(64.dp).clip(RoundedCornerShape(14.dp)).clickable(onClick = attachment).padding(vertical = 10.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                            Box(Modifier.size(48.dp).clip(RoundedCornerShape(14.dp)).background(fc.paper), contentAlignment = Alignment.Center) { Icon(icon, null, Modifier.size(23.dp), fc.secondary) }
                            Text(name, Modifier.padding(top = 7.dp), style = MaterialTheme.typography.bodySmall, color = fc.secondary)
                        }
                    }
                }
            }
        }
    }
}

@Composable fun Outgoing(text: String, state: String, reader: Boolean) {
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End) {
        SelectionContainer {
            Text(text, Modifier.widthIn(max = if (reader) 400.dp else 300.dp).clip(RoundedCornerShape(16.dp, 3.dp, 16.dp, 16.dp))
                .background(fc.tint).padding(horizontal = 14.dp, vertical = 11.dp), style = MaterialTheme.typography.bodyLarge)
        }
        if (state.isNotEmpty()) Text(state, Modifier.padding(top = 4.dp, end = 3.dp), style = MaterialTheme.typography.bodySmall, color = fc.secondary)
    }
}
@Composable fun CodeSample() {
    val clipboard = LocalClipboardManager.current
    var copied by remember { mutableStateOf(false) }
    val code = "{\n  \"maxFileBytes\": 52428800,\n  \"exampleOnly\": true,\n  \"filename\": \"mobile_factory_long_filename_layout_test.png\"\n}"
    Column(Modifier.fillMaxWidth().padding(top = 16.dp).clip(RoundedCornerShape(12.dp)).background(fc.canvas)) {
        Row(Modifier.fillMaxWidth().padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("JSON · 示例", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = fc.secondary)
            GlyphButton(if (copied) Icons.Outlined.Check else Icons.Outlined.ContentCopy, "复制代码", { clipboard.setText(AnnotatedString(code)); copied = true })
        }
        SelectionContainer { Text(code, Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(start = 12.dp, end = 12.dp, bottom = 12.dp),
            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace), softWrap = false) }
    }
}
