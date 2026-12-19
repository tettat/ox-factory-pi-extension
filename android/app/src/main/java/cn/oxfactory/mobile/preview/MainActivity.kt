package cn.oxfactory.mobile.preview

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.animation.*
import androidx.compose.animation.core.tween
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.core.view.WindowCompat
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightStatusBars = true
        WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightNavigationBars = true
        setContent {
            FactoryApp(intent.getStringExtra("screen") ?: "workers", intent.getStringExtra("theme"),
                intent.getFloatExtra("fontScale", 0f), intent.getStringExtra("scenario"))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable fun FactoryApp(initial: String, initialTheme: String?, initialScale: Float, initialScenario: String?) {
    val context = LocalContext.current
    val prefs = remember { context.getSharedPreferences("design-preview", 0) }
    var theme by rememberSaveable { mutableStateOf(paletteFor(initialTheme ?: prefs.getString("theme", if (prefs.getBoolean("blue", false)) "blue" else "green")).key) }
    var motionOpen by rememberSaveable { mutableStateOf(initial == "motion") }
    var reduceMotion by rememberSaveable { mutableStateOf(prefs.getBoolean("reduce-loading-motion", false)) }
    var rootTab by rememberSaveable { mutableIntStateOf(when(initial) { "overview" -> 1; "usage" -> 2; "settings" -> 3; else -> 0 }) }
    var selected by rememberSaveable { mutableStateOf(if (initial == "chat") "genta" else "") }
    var sheet by rememberSaveable { mutableStateOf("") }
    var fontPreview by rememberSaveable { mutableFloatStateOf(initialScale) }
    var scenario by rememberSaveable { mutableStateOf(initialScenario ?: "normal") }
    var refreshing by remember { mutableStateOf(false) }
    var readIds by rememberSaveable { mutableStateOf("") }
    val drafts = remember { mutableStateMapOf<String, String>().apply {
        workers.forEach { put(it.id, prefs.getString("draft-${it.id}", "") ?: "") }
    } }
    val messages = remember { mutableStateListOf<DemoMessage>().apply {
        runCatching {
            val a = JSONArray(prefs.getString("outbox", "[]"))
            repeat(a.length()) { val v = a.getJSONObject(it); add(DemoMessage(v.getLong("id"), v.getString("worker"), v.getString("text"), v.getBoolean("accepted"))) }
        }
    } }
    fun persistMessages() {
        val a = JSONArray()
        messages.forEach { a.put(JSONObject().put("id", it.id).put("worker", it.workerId).put("text", it.text).put("accepted", it.accepted)) }
        prefs.edit().putString("outbox", a.toString()).apply()
    }
    val scope = rememberCoroutineScope()
    val snack = remember { SnackbarHostState() }
    val listState = rememberLazyListState()
    val chatStates = workers.associate { it.id to rememberLazyListState() }
    val saveable = rememberSaveableStateHolder()
    fun tip(s: String) { scope.launch { snack.showSnackbar(s) } }
    fun openWorker(w: Worker) { selected = w.id; readIds += "|${w.id}|" }
    fun refresh() {
        scope.launch {
            refreshing = true; delay(1700); refreshing = false
            if (scenario == "offline") tip("当前为离线演示，保留本地内容")
            else if (scenario == "error") tip("刷新失败示例，可重试；本地内容不清空")
        }
    }
    // Simulated delivery lives above the pages, not in the composable chat lifecycle.
    // Durable local queue survives process recreation; no network requests are made.
    LaunchedEffect(messages.count { !it.accepted }, scenario) {
        if (scenario == "normal") {
            while (messages.any { !it.accepted }) {
                delay(3000)
                val index = messages.indexOfFirst { !it.accepted }
                if (index >= 0) { messages[index] = messages[index].copy(accepted = true); persistMessages() }
            }
        }
    }
    BackHandler(selected.isNotEmpty() || motionOpen) { selected = ""; motionOpen = false }
    val systemDensity = LocalDensity.current
    CompositionLocalProvider(LocalDensity provides Density(systemDensity.density, if (fontPreview > 0) fontPreview else systemDensity.fontScale), LocalReduceLoadingMotion provides reduceMotion) {
        FactoryTheme(theme) {
            val colors = fc
            SideEffect {
                val window = (context as? ComponentActivity)?.window
                if (window != null) {
                    window.statusBarColor = colors.canvas.toArgb()
                    window.navigationBarColor = colors.canvas.toArgb()
                    WindowCompat.getInsetsController(window, window.decorView).apply {
                        isAppearanceLightStatusBars = !colors.dark
                        isAppearanceLightNavigationBars = !colors.dark
                    }
                }
            }
            Surface(color = fc.canvas, modifier = Modifier.fillMaxSize()) {
                Scaffold(containerColor = fc.canvas, snackbarHost = { SnackbarHost(snack) }, bottomBar = {
                    if (selected.isEmpty() && !motionOpen) BottomTabs(rootTab, { rootTab = it }, workers.count { it.unread > 0 && !readIds.contains("|${it.id}|") })
                }) { padding ->
                    Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.TopCenter) {
                        AnimatedContent(targetState = if (motionOpen) "motion" else if (selected.isNotEmpty()) "chat:$selected" else "root:$rootTab",
                            transitionSpec = {
                                if (targetState.startsWith("chat")) (fadeIn(tween(180)) + slideInHorizontally(tween(220)) { it / 10 }) togetherWith fadeOut(tween(120))
                                else fadeIn(tween(160)) togetherWith fadeOut(tween(100))
                            }, label = "page", modifier = Modifier.widthIn(max = 720.dp).fillMaxSize()) { page ->
                            if (page == "motion") {
                                MotionPage({ motionOpen = false; rootTab = 3 }, { sheet = "appearance" }, reduceMotion, {
                                    reduceMotion = it; prefs.edit().putBoolean("reduce-loading-motion", it).apply()
                                })
                            } else if (page.startsWith("chat")) {
                                val worker = workers.firstOrNull { it.id == page.removePrefix("chat:") } ?: workers[0]
                                ChatPage(worker, drafts[worker.id] ?: "", { s -> drafts[worker.id] = s; prefs.edit().putString("draft-${worker.id}", s).apply() },
                                    messages.filter { it.workerId == worker.id }, chatStates.getValue(worker.id), refreshing,
                                    scenario, { selected = "" }, { sheet = "worker:${worker.id}" }, { refresh() }, {
                                        val text = drafts[worker.id].orEmpty().trim()
                                        if (validDraft(text)) {
                                            messages.add(DemoMessage(System.currentTimeMillis(), worker.id, text, false)); persistMessages()
                                            drafts[worker.id] = ""; prefs.edit().remove("draft-${worker.id}").apply()
                                        }
                                    }, { sheet = "attachment" })
                            } else saveable.SaveableStateProvider(page) {
                                when (page) {
                                    "root:0" -> WorkersPage(listState, readIds, messages.toList(), scenario, refreshing,
                                        { openWorker(it) }, { sheet = "device" }, { sheet = "appearance" }, { refresh() })
                                    "root:1" -> OverviewPage({ openWorker(it) }, { rootTab = 0 }, { rootTab = 2 }, { sheet = "device" }, { sheet = "appearance" })
                                    "root:2" -> UsagePage({ sheet = "usage" }, { sheet = "device" }, { sheet = "appearance" })
                                    else -> SettingsPage(theme, scenario, messages.size, { if (it == "motion") motionOpen = true else sheet = it }, { sheet = "appearance" })
                                }
                            }
                        }
                    }
                }
                if (sheet.isNotEmpty()) ModalBottomSheet(onDismissRequest = { sheet = "" }, containerColor = fc.canvas,
                    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
                    SheetContent(sheet, theme, scenario, fontPreview, messages.size,
                        { theme = it; prefs.edit().putString("theme", it).apply() }, { scenario = it }, { fontPreview = it },
                        { messages.clear(); persistMessages(); tip("演示消息已清除，未改动工厂数据"); sheet = "" },
                        { tip(it) }, { sheet = "" })
                }
            }
        }
    }
}

@Composable fun BottomTabs(selected: Int, onSelect: (Int) -> Unit, unread: Int) {
    val labels = listOf("员工", "概览", "用量", "设置")
    val icons = listOf(Icons.Outlined.People, Icons.Outlined.GridView, Icons.Outlined.BarChart, Icons.Outlined.Settings)
    Column(Modifier.background(fc.paper)) {
        Hairline()
        Row(Modifier.fillMaxWidth().heightIn(min = 66.dp).padding(vertical = 3.dp)) {
            labels.forEachIndexed { index, label ->
                Column(Modifier.weight(1f).clip(RoundedCornerShape(12.dp)).clickable { onSelect(index) }.padding(vertical = 7.dp),
                    horizontalAlignment = Alignment.CenterHorizontally) {
                    Box(Modifier.width(48.dp).height(28.dp).clip(RoundedCornerShape(10.dp))
                        .background(if (index == selected) fc.tint else Color.Transparent), contentAlignment = Alignment.Center) {
                        Icon(icons[index], null, Modifier.size(22.dp), if (selected == index) fc.accent else fc.secondary)
                        if (index == 0 && unread > 0) Box(Modifier.align(Alignment.TopEnd).padding(end = 4.dp, top = 2.dp).size(5.dp).background(fc.amber, CircleShape))
                    }
                    Text(label, Modifier.padding(top = 3.dp), style = MaterialTheme.typography.labelMedium,
                        color = if (index == selected) fc.accent else fc.secondary, fontWeight = if (index == selected) FontWeight.SemiBold else FontWeight.Normal)
                }
            }
        }
    }
}
