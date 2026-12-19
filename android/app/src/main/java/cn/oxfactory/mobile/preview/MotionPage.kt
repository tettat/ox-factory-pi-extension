package cn.oxfactory.mobile.preview

import androidx.compose.animation.*
import androidx.compose.animation.core.tween
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

@Composable fun MotionPage(back: () -> Unit, palette: () -> Unit, reduced: Boolean, setReduced: (Boolean) -> Unit) {
    var variant by rememberSaveable { mutableIntStateOf(0) }
    var initialLoading by rememberSaveable { mutableStateOf(true) }
    var showMascot by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    var replay by remember { mutableIntStateOf(0) }
    LaunchedEffect(initialLoading) {
        showMascot = false
        if (initialLoading) { delay(180); showMascot = true }
    }
    LaunchedEffect(replay) {
        if (replay > 0) { refreshing = true; delay(2200); refreshing = false }
    }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().heightIn(min = 60.dp), verticalAlignment = Alignment.CenterVertically) {
            GlyphButton(Icons.Outlined.ArrowBack, "返回设置", back)
            Text("加载动效", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
            GlyphButton(Icons.Outlined.Palette, "选择配色", palette)
        }
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
            Text("PC 的牛马，来到手机上。", Modifier.padding(horizontal = 20.dp, vertical = 8.dp), style = MaterialTheme.typography.bodyLarge)
            Segments(listOf("跑步", "吃草", "小牛下车"), variant, { variant = it }, Modifier.padding(horizontal = 20.dp, vertical = 6.dp))
            SectionTitle("首次进入", "无缓存 · 演示")
            CardGroup(Modifier.padding(horizontal = 20.dp)) {
                Box(Modifier.fillMaxWidth().height(162.dp), contentAlignment = Alignment.Center) {
                    if (initialLoading) {
                        androidx.compose.animation.AnimatedVisibility(showMascot, enter = fadeIn(tween(if (reduced) 0 else 160)), exit = fadeOut(tween(80))) {
                            Column(horizontalAlignment = Alignment.CenterHorizontally,
                                modifier = Modifier.semantics { contentDescription = "首次加载演示"; progressBarRangeInfo = ProgressBarRangeInfo.Indeterminate }) {
                                Box(Modifier.clip(RoundedCornerShape(14.dp)).background(if (fc.dark) Color(0xFFF5EFDF) else Color.Transparent)) {
                                    FactoryMascot(listOf("running", "grazing", "cow-truck")[variant], Modifier.width(248.dp).height(116.dp))
                                }
                                Text("加载会话", style = MaterialTheme.typography.bodySmall, color = fc.secondary)
                            }
                        }
                    } else Row(Modifier.padding(horizontal = 24.dp), verticalAlignment = Alignment.CenterVertically) {
                        Avatar("genta", 44.dp)
                        Column(Modifier.padding(start = 12.dp)) {
                            Text("元太", style = MaterialTheme.typography.titleMedium)
                            Text("内容已显示 · 示例", style = MaterialTheme.typography.bodyMedium, color = fc.secondary)
                        }
                    }
                }
                Hairline()
                TextButton({ initialLoading = !initialLoading }, Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
                    Text(if (initialLoading) "模拟加载完成" else "重放首次加载")
                }
            }
            SectionTitle("已有消息", "不遮挡正文")
            CardGroup(Modifier.padding(horizontal = 20.dp)) {
                Row(Modifier.padding(start = 16.dp, end = 4.dp).fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Avatar("genta", 28.dp)
                    Text("元太", Modifier.weight(1f).padding(start = 10.dp), style = MaterialTheme.typography.titleMedium)
                    if (refreshing) TinyRefresh() else GlyphButton(Icons.Outlined.Refresh, "重放缓存补拉", { replay++ })
                }
                Text("上次的消息直接留在这里，仍然可以读。", Modifier.padding(start = 16.dp, end = 16.dp, bottom = 14.dp),
                    style = MaterialTheme.typography.bodyLarge)
            }
            Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 16.dp, top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("减少加载动效", Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                Switch(reduced, setReduced, Modifier.semantics { contentDescription = "减少加载动效" })
            }
            Text("原生动画预览 · 不代表网络速度或员工工作状态", Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
                style = MaterialTheme.typography.bodySmall, color = fc.secondary)
        }
    }
}
