package cn.oxfactory.mobile.preview

import androidx.compose.animation.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*

@Composable fun WorkersPage(list: LazyListState, readIds: String, messages: List<DemoMessage>, scenario: String,
    loading: Boolean, onOpen: (Worker) -> Unit, onDevice: () -> Unit, onPalette: () -> Unit, onRefresh: () -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    var filter by rememberSaveable { mutableIntStateOf(0) }
    var expanded by rememberSaveable { mutableStateOf(false) }
    val effective = workers.map { if (readIds.contains("|${it.id}|")) it.copy(unread = 0) else it }
    val visible = filterWorkers(effective, query, filter)
    Column(Modifier.fillMaxSize()) {
        Header("员工", onDevice, onPalette)
        Row(Modifier.padding(horizontal = 20.dp).fillMaxWidth().heightIn(min = 48.dp).clip(RoundedCornerShape(13.dp)).background(fc.paper), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.Search, null, Modifier.padding(start = 13.dp).size(20.dp), fc.faint)
            BasicTextField(query, { query = it }, Modifier.weight(1f).padding(12.dp), singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium.copy(color = fc.ink), decorationBox = {
                    if (query.isEmpty()) Text("搜索员工或消息", style = MaterialTheme.typography.bodyMedium, color = fc.faint)
                    it()
                })
            if (query.isNotEmpty()) GlyphButton(Icons.Outlined.Close, "清除搜索", { query = "" })
        }
        Row(Modifier.padding(start = 20.dp, end = 8.dp, top = 4.dp, bottom = 2.dp).fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            listOf("全部", "未读", "关注").forEachIndexed { index, label ->
                TextButton(onClick = { filter = index }, contentPadding = PaddingValues(horizontal = 12.dp)) {
                    Text(label, color = if (filter == index) fc.accent else fc.secondary,
                        fontWeight = if (filter == index) FontWeight.Bold else FontWeight.Normal)
                }
            }
            Spacer(Modifier.weight(1f))
            if (loading) TinyRefresh()
            else GlyphButton(Icons.Outlined.Refresh, "刷新演示", onRefresh, fc.secondary)
        }
        if (scenario != "normal") Row(Modifier.fillMaxWidth().background(fc.tint).padding(horizontal = 20.dp, vertical = 7.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(if (scenario == "offline") Icons.Outlined.WifiOff else Icons.Outlined.ErrorOutline, null, Modifier.size(16.dp), fc.secondary)
            Text(if (scenario == "offline") "离线演示 · 本地内容仍可查看" else "失败演示 · 保留上次内容", Modifier.padding(start = 8.dp),
                color = fc.secondary, style = MaterialTheme.typography.bodySmall)
        }
        LazyColumn(state = list, modifier = Modifier.weight(1f), contentPadding = PaddingValues(bottom = 16.dp)) {
            items(visible, key = { it.id }) { w -> WorkerRow(w, messages.lastOrNull { it.workerId == w.id }, { onOpen(w) }) }
            if (visible.isEmpty()) item { EmptyState("没有找到员工", if (query.isNotEmpty()) "试试姓名或角色。" else "这里暂时没有符合条件的员工。", "查看全部") { query = ""; filter = 0 } }
            if (query.isEmpty() && filter == 0) item {
                Row(Modifier.fillMaxWidth().clickable { expanded = !expanded }.padding(horizontal = 20.dp).heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(if (expanded) Icons.Outlined.ExpandMore else Icons.Outlined.ChevronRight, null, Modifier.size(20.dp), fc.secondary)
                    Text("折叠的员工", Modifier.padding(start = 8.dp).weight(1f), style = MaterialTheme.typography.bodyMedium, color = fc.secondary)
                    Text("1", style = MaterialTheme.typography.bodySmall, color = fc.faint)
                }
                AnimatedVisibility(expanded) { WorkerRow(workers.last(), null, { onOpen(workers.last()) }) }
            }
        }
    }
}

@Composable fun WorkerRow(worker: Worker, latest: DemoMessage?, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).heightIn(min = 78.dp).padding(horizontal = 20.dp, vertical = 11.dp), verticalAlignment = Alignment.Top) {
        Avatar(worker.id, 48.dp, worker.busy)
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(worker.name, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.titleMedium, color = if (worker.followed) fc.ink else fc.secondary)
                Text(if (latest != null) "刚刚" else worker.time, Modifier.padding(start = 10.dp), style = MaterialTheme.typography.bodySmall, color = fc.faint)
            }
            Row(Modifier.padding(top = 5.dp).fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                if (latest != null && !latest.accepted) Icon(Icons.Outlined.Schedule, "演示发送中", Modifier.padding(end = 4.dp).size(14.dp), fc.amber)
                Text(latest?.text ?: worker.preview, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyMedium, color = fc.secondary)
                if (worker.unread > 0) Box(Modifier.padding(start = 10.dp).sizeIn(minWidth = 19.dp, minHeight = 19.dp)
                    .background(fc.accent, CircleShape).padding(horizontal = 5.dp), contentAlignment = Alignment.Center) {
                    Text(worker.unread.toString(), color = fc.onAccent, fontSize = 11.sp, lineHeight = 16.sp)
                } else if (!worker.followed) Icon(Icons.Outlined.NotificationsOff, "不提醒", Modifier.padding(start = 8.dp).size(15.dp), fc.faint)
            }
        }
    }
    Hairline(Modifier.padding(start = 80.dp, end = 20.dp))
}

@Composable fun OverviewPage(onOpen: (Worker) -> Unit, onWorkers: () -> Unit, onUsage: () -> Unit, onDevice: () -> Unit, onPalette: () -> Unit) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        Header("概览", onDevice, onPalette)
        Column(Modifier.padding(horizontal = 20.dp, vertical = 12.dp)) {
            Eyebrow("今天 · 11 月 1 日")
            Text("工厂，一切有序。", Modifier.padding(top = 6.dp), style = MaterialTheme.typography.titleLarge)
        }
        CardGroup(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
            Row(Modifier.padding(vertical = 20.dp)) {
                listOf(Triple("2", "进行中", onWorkers), Triple("5", "空闲", onWorkers), Triple("3.24M", "今日 Token", onUsage)).forEach { (n, label, tap) ->
                    Column(Modifier.weight(1f).clickable(onClick = tap).padding(horizontal = 8.dp, vertical = 4.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(n, fontSize = 24.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                        Text(label, Modifier.padding(top = 4.dp), style = MaterialTheme.typography.bodySmall, color = fc.secondary)
                    }
                }
            }
        }
        SectionTitle("正在进行", "查看员工", onWorkers)
        WorkerRow(workers[1], null, { onOpen(workers[1]) })
        WorkerRow(workers[4], null, { onOpen(workers[4]) })
        SectionTitle("最近完成")
        Column(Modifier.padding(horizontal = 20.dp)) {
            listOf("上传限制检查" to "元太 · 14:32", "消息排版验收" to "柯南 · 13:16").forEach { (name, time) ->
                Row(Modifier.fillMaxWidth().heightIn(min = 68.dp).clickable { onOpen(if (name.startsWith("上传")) workers[0] else workers[5]) }, verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.CheckCircle, null, Modifier.size(20.dp), fc.accent)
                    Column(Modifier.padding(start = 12.dp).weight(1f)) {
                        Text(name, style = MaterialTheme.typography.bodyLarge)
                        Text(time, style = MaterialTheme.typography.bodySmall, color = fc.secondary)
                    }
                    Icon(Icons.Outlined.ChevronRight, null, Modifier.size(20.dp), fc.faint)
                }
            }
        }
    }
}

@Composable fun UsagePage(onInfo: () -> Unit, onDevice: () -> Unit, onPalette: () -> Unit) {
    var range by rememberSaveable { mutableIntStateOf(0) }
    var selectedBar by rememberSaveable { mutableIntStateOf(-1) }
    val factor = listOf(1L, 6L, 24L)[range]
    val labels = when(range) { 0 -> listOf("08", "10", "12", "14", "16", "18", "20"); 1 -> listOf("一", "二", "三", "四", "五", "六", "日"); else -> listOf("1", "5", "10", "15", "20", "25", "30") }
    val heights = listOf(.22f, .44f, .3f, .75f, .5f, .92f, .63f)
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        Header("用量", onDevice, onPalette)
        Segments(listOf("今天", "本周", "本月"), range, { range = it; selectedBar = -1 }, Modifier.padding(horizontal = 20.dp))
        Column(Modifier.padding(horizontal = 24.dp, vertical = 22.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Eyebrow("总 Token")
                Spacer(Modifier.weight(1f))
                Text("输入 + 输出", style = MaterialTheme.typography.bodySmall, color = fc.faint)
            }
            Row(Modifier.padding(top = 4.dp), verticalAlignment = Alignment.Bottom) {
                Text(formatTokens(sampleUsage.total * factor).removeSuffix("M"), fontSize = 42.sp, lineHeight = 50.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-1).sp)
                Text("M", Modifier.padding(start = 4.dp, bottom = 6.dp), style = MaterialTheme.typography.titleLarge, color = fc.secondary)
            }
            Row(Modifier.fillMaxWidth().padding(top = 14.dp)) {
                Column(Modifier.weight(1f)) { Eyebrow("输入"); Text(formatTokens(sampleUsage.input * factor), style = MaterialTheme.typography.titleMedium) }
                Column(Modifier.weight(1f)) { Eyebrow("输出"); Text(formatTokens(sampleUsage.output * factor), style = MaterialTheme.typography.titleMedium) }
                Column(Modifier.weight(1f)) { Eyebrow("缓存命中率"); Text("66.8%", style = MaterialTheme.typography.titleMedium, color = fc.accent) }
            }
        }
        CardGroup(Modifier.padding(horizontal = 20.dp)) {
            Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(if (selectedBar < 0) "Token 趋势" else "${labels[selectedBar]}${if (range == 0) " 时" else if (range == 2) " 日" else ""} · ${formatTokens((heights[selectedBar] * 800_000 * factor).toLong())}",
                    Modifier.weight(1f), style = MaterialTheme.typography.labelLarge)
                GlyphButton(Icons.Outlined.Info, "用量统计口径", onInfo, fc.faint)
            }
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp).height(142.dp), horizontalArrangement = Arrangement.SpaceEvenly) {
                heights.forEachIndexed { i, h ->
                    Column(Modifier.weight(1f).fillMaxHeight().clickable { selectedBar = i }.padding(horizontal = 8.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Bottom) {
                        Box(Modifier.widthIn(max = 24.dp).fillMaxWidth().height((h * 105).dp).clip(RoundedCornerShape(topStart = 5.dp, topEnd = 5.dp))
                            .background(if (i == selectedBar || selectedBar < 0 && i == 5) fc.accent else fc.tint))
                        Text(labels[i], Modifier.padding(top = 9.dp, bottom = 7.dp), style = MaterialTheme.typography.bodySmall, color = fc.secondary)
                    }
                }
            }
        }
        SectionTitle("员工用量", "Token")
        listOf(workers[1] to 1_280_000L, workers[2] to 960_000L, workers[0] to 640_000L, workers[3] to 360_000L).forEachIndexed { index, (w, n) ->
            Row(Modifier.fillMaxWidth().clickable(onClick = onInfo).padding(horizontal = 20.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("${index + 1}", Modifier.width(22.dp), style = MaterialTheme.typography.bodySmall, color = fc.faint)
                Avatar(w.id, 32.dp)
                Text(w.name, Modifier.weight(1f).padding(start = 10.dp), style = MaterialTheme.typography.bodyMedium)
                Text(formatTokens(n * factor), style = MaterialTheme.typography.labelLarge)
            }
        }
        Text("示例数据 · 缓存已计入输入，不重复累加。", Modifier.padding(horizontal = 20.dp, vertical = 16.dp), style = MaterialTheme.typography.bodySmall, color = fc.secondary)
    }
}

@Composable fun SettingsPage(theme: String, scenario: String, cacheCount: Int, open: (String) -> Unit, toggle: () -> Unit) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, top = 14.dp, bottom = 20.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("设置", Modifier.weight(1f), style = MaterialTheme.typography.headlineMedium)
            GlyphButton(Icons.Outlined.Palette, "切换设计风格", toggle)
        }
        CardGroup(Modifier.padding(horizontal = 20.dp)) {
            RowAction(Icons.Outlined.Devices, "连接与设备", "工作电脑", onClick = { open("device") })
            Hairline(Modifier.padding(start = 50.dp))
            RowAction(Icons.Outlined.NotificationsNone, "通知与关注", onClick = { open("notification") })
        }
        Spacer(Modifier.height(16.dp))
        CardGroup(Modifier.padding(horizontal = 20.dp)) {
            RowAction(Icons.Outlined.Palette, "外观", paletteFor(theme).label, onClick = { open("appearance") })
            Hairline(Modifier.padding(start = 50.dp))
            RowAction(Icons.Outlined.Storage, "本地存储", "$cacheCount 条演示消息", onClick = { open("storage") })
        }
        Spacer(Modifier.height(16.dp))
        CardGroup(Modifier.padding(horizontal = 20.dp)) {
            RowAction(Icons.Outlined.Tune, "体验检验", if (scenario == "normal") "正常" else if (scenario == "offline") "离线" else "失败", onClick = { open("lab") })
            Hairline(Modifier.padding(start = 50.dp))
            RowAction(Icons.Outlined.Animation, "加载动效", "PC 牛马", onClick = { open("motion") })
            Hairline(Modifier.padding(start = 50.dp))
            RowAction(Icons.Outlined.Info, "关于预览", "0.2", onClick = { open("about") })
        }
        Text("离线交互原型 · 数据均为示例", Modifier.padding(horizontal = 24.dp, vertical = 22.dp), style = MaterialTheme.typography.bodySmall, color = fc.faint)
    }
}

@Composable fun SheetContent(sheet: String, theme: String, scenario: String, fontScale: Float, count: Int,
    setTheme: (String) -> Unit, setScenario: (String) -> Unit, setFont: (Float) -> Unit,
    clear: () -> Unit, tip: (String) -> Unit, close: () -> Unit) {
    var confirm by remember { mutableStateOf(false) }
    var notify by rememberSaveable { mutableStateOf(true) }
    var attention by rememberSaveable { mutableIntStateOf(0) }
    val worker = workers.firstOrNull { "worker:${it.id}" == sheet }
    val title = when(sheet) { "device" -> "连接与设备"; "appearance" -> "外观"; "notification" -> "通知与关注"; "storage" -> "本地存储";
        "usage" -> "统计口径"; "attachment" -> "附件"; "lab" -> "体验检验"; "about" -> "关于预览"; else -> "员工资料" }
    Column(Modifier.fillMaxWidth().heightIn(max = 640.dp).verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, bottom = 28.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
            GlyphButton(Icons.Outlined.Close, "关闭", close)
        }
        Spacer(Modifier.height(12.dp))
        when(sheet) {
            "device" -> {
                CardGroup { RowAction(Icons.Outlined.DesktopWindows, "工作电脑", "当前示例", onClick = { tip("这里只预览设备选择，不连接真实电脑") })
                    Hairline(Modifier.padding(start = 50.dp))
                    RowAction(Icons.Outlined.Laptop, "家里的电脑", "未选择", onClick = { tip("此版本未接入真实设备") }) }
                SectionTitle("连接线路")
                CardGroup {
                    listOf(Icons.Outlined.Wifi to "局域网", Icons.Outlined.Language to "Cloudflare", Icons.Outlined.Link to "备用中继").forEach { (i, label) ->
                        RowAction(i, label, onClick = { tip("${label}连接入口示例，当前没有网络请求") })
                    }
                }
                Text("正式版保留多入口与原有配对认证，切换线路不会重复提交消息。", Modifier.padding(top = 16.dp), style = MaterialTheme.typography.bodyMedium, color = fc.secondary)
            }
            "appearance" -> {
                palettes.forEach { p ->
                    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).clickable { setTheme(p.key) }.padding(vertical = 12.dp, horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(40.dp).clip(RoundedCornerShape(12.dp)).background(p.colors.canvas).border(1.dp, p.colors.line, RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) {
                            Box(Modifier.size(18.dp).clip(RoundedCornerShape(5.dp)).background(p.colors.accent))
                        }
                        Column(Modifier.weight(1f).padding(start = 14.dp)) {
                            Text(p.label, style = MaterialTheme.typography.titleMedium)
                            Text(p.detail, style = MaterialTheme.typography.bodySmall, color = fc.secondary)
                        }
                        if (theme == p.key) Icon(Icons.Outlined.Check, "已选择", Modifier.size(22.dp), fc.accent)
                    }
                }
                Text("同一套布局与交互，只切换视觉基调。", Modifier.padding(top = 12.dp), style = MaterialTheme.typography.bodySmall, color = fc.secondary)
            }
            "lab" -> {
                Text("字体压力测试", style = MaterialTheme.typography.titleMedium)
                Segments(listOf("系统", "大字 130%", "大字 160%"), if (fontScale == 1.3f) 1 else if (fontScale == 1.6f) 2 else 0,
                    { setFont(listOf(0f, 1.3f, 1.6f)[it]) }, Modifier.padding(vertical = 10.dp))
                Text("网络状态示例", Modifier.padding(top = 16.dp), style = MaterialTheme.typography.titleMedium)
                Segments(listOf("正常", "离线", "失败"), listOf("normal", "offline", "error").indexOf(scenario).coerceAtLeast(0),
                    { setScenario(listOf("normal", "offline", "error")[it]) }, Modifier.padding(vertical = 10.dp))
                Text("这些是可控的体验样例，不代表当前工厂状态。列表刷新演示会保留内容；离线演示的发送保留在本地，恢复正常后模拟受理。", Modifier.padding(top = 12.dp), style = MaterialTheme.typography.bodyMedium, color = fc.secondary)
            }
            "storage" -> {
                Text("$count 条", style = MaterialTheme.typography.headlineMedium)
                Text("本机演示消息", style = MaterialTheme.typography.bodyMedium, color = fc.secondary)
                Text("草稿和演示发件箱保存在本地，切页或重开应用不丢。此预览没有读取真实聊天历史。", Modifier.padding(vertical = 18.dp), style = MaterialTheme.typography.bodyMedium)
                OutlinedButton(onClick = { confirm = true }, modifier = Modifier.fillMaxWidth()) { Text("清除演示消息") }
            }
            "notification" -> {
                CardGroup {
                    RowAction(Icons.Outlined.Notifications, "消息通知", onClick = { notify = !notify }, trailing = { Switch(notify, { notify = it }) })
                }
                Text("仅演示设置交互，不申请系统通知权限。正式版遵循员工的关注／不关注／折叠设置，并同步 PC 已读状态。", Modifier.padding(top = 18.dp), style = MaterialTheme.typography.bodyMedium, color = fc.secondary)
            }
            "usage" -> {
                Text("总量 = 输入 + 输出", style = MaterialTheme.typography.titleMedium)
                Text("缓存命中的 Token 属于输入，不再额外相加。命中率 = 缓存输入 ÷ 全部输入。", Modifier.padding(top = 12.dp), style = MaterialTheme.typography.bodyLarge)
                Text("这里的图表与排行均为设计样例，不读取账单、不估算费用。正式版需按模型核对统计口径。", Modifier.padding(top = 16.dp), style = MaterialTheme.typography.bodyMedium, color = fc.secondary)
            }
            "attachment" -> Text("附件入口与展开动画已提供。文件选择和上传尚未接入，当前不会读取手机文件。", style = MaterialTheme.typography.bodyLarge)
            "about" -> {
                Text("牛马工厂 · Android 原生预览", style = MaterialTheme.typography.titleMedium)
                Text("Kotlin · Jetpack Compose\n独立包名，不替换已有网页或应用。\n没有网络权限，不访问工厂和模型。", Modifier.padding(vertical = 16.dp), style = MaterialTheme.typography.bodyMedium, color = fc.secondary)
                Text("设计重点：更快看到消息、更少无用信息、长文本不挤坏布局。", style = MaterialTheme.typography.bodyLarge)
            }
            else -> if (worker != null) {
                Avatar(worker.id, 64.dp, worker.busy)
                Text(worker.name, Modifier.padding(top = 14.dp), style = MaterialTheme.typography.titleLarge)
                Text(worker.role, style = MaterialTheme.typography.bodyMedium, color = fc.secondary)
                Text("负责人：${worker.manager ?: "用户"}", Modifier.padding(vertical = 18.dp), style = MaterialTheme.typography.bodyLarge)
                Segments(listOf("关注", "不关注", "折叠"), attention, { attention = it })
                Text("本页选择仅作交互演示，不修改员工关系或通信授权。", Modifier.padding(top = 18.dp), style = MaterialTheme.typography.bodySmall, color = fc.secondary)
            }
        }
    }
    if (confirm) AlertDialog(onDismissRequest = { confirm = false }, title = { Text("清除本地演示消息？") },
        text = { Text("不会清除草稿、真实工厂消息或账号。") },
        confirmButton = { TextButton(onClick = { confirm = false; clear() }) { Text("清除") } },
        dismissButton = { TextButton(onClick = { confirm = false }) { Text("取消") } })
}
