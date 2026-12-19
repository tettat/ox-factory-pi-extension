package cn.oxfactory.mobile.preview

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable internal fun ChatFontPage(selected: ChatFont, select: (ChatFont) -> Unit, back: () -> Unit) {
    var licenses by rememberSaveable { mutableStateOf(false) }
    BackHandler { if (licenses) licenses = false else back() }
    Column(Modifier.fillMaxSize().background(fc.canvas).navigationBarsPadding()) {
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).background(fc.paper), verticalAlignment = Alignment.CenterVertically) {
            GlyphButton(Icons.AutoMirrored.Outlined.ArrowBack, "返回设置", back)
            Text("聊天字体", style = MaterialTheme.typography.titleLarge)
        }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
            CardGroup {
                Column(Modifier.selectableGroup()) {
                    ChatFont.entries.forEachIndexed { index, font ->
                        Row(Modifier.fillMaxWidth().selectable(selected == font, role = Role.RadioButton, onClick = { select(font) })
                            .heightIn(min = 60.dp).padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(font.label, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
                            RadioButton(selected == font, onClick = null)
                        }
                        if (index < ChatFont.entries.lastIndex) Hairline(Modifier.padding(horizontal = 16.dp))
                    }
                }
            }
            CardGroup {
                Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("正文预览", style = MaterialTheme.typography.labelMedium, color = fc.secondary)
                    NativeMarkdown("春风又绿江南岸，明月何时照我还。\n\n**让阅读更舒服。**\n\nStay curious. 0123456789\n\n代码 `val ready = true` · 公式 \\(x^2+y^2\\)", Modifier.fillMaxWidth(), selected)
                }
            }
            Text("仅用于聊天正文", style = MaterialTheme.typography.bodySmall, color = fc.secondary)
            TextButton(onClick = { licenses = true }, contentPadding = PaddingValues(0.dp)) { Text("字体许可") }
        }
    }
    if (licenses) FontLicenseDialog { licenses = false }
}

@Composable private fun FontLicenseDialog(close: () -> Unit) {
    val context = LocalContext.current.applicationContext
    val text by produceState("") {
        value = withContext(Dispatchers.IO) {
            context.assets.open("font-licenses/NOTICE.txt").bufferedReader().use { it.readText() } + "\n\n" +
                listOf("chat_serif-OFL.txt", "chat_kai-OFL.txt").joinToString("\n\n") { name ->
                    context.assets.open("font-licenses/$name").bufferedReader().use { it.readText() }
                }
        }
    }
    AlertDialog(onDismissRequest = close, title = { Text("字体许可") },
        text = { Text(text, Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState()), style = MaterialTheme.typography.bodySmall) },
        confirmButton = { TextButton(close) { Text("关闭") } })
}
