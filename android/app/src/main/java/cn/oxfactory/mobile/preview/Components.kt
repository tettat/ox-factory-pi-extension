package cn.oxfactory.mobile.preview

import android.graphics.BitmapFactory
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*

@Composable fun Avatar(id: String, size: Dp = 48.dp, busy: Boolean = false) {
    val resources = LocalContext.current.resources
    val bitmap = remember(id) {
        BitmapFactory.decodeResource(resources, avatarId(id), BitmapFactory.Options().apply { inSampleSize = 8; inScaled = false }).asImageBitmap()
    }
    Box(Modifier.size(size)) {
        Image(bitmap, null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize().clip(RoundedCornerShape(size * .32f)))
        if (busy) Box(Modifier.size(12.dp).align(Alignment.BottomEnd).offset(2.dp, 2.dp)
            .background(fc.canvas, CircleShape).padding(2.dp).background(fc.amber, CircleShape))
    }
}
@Composable fun GlyphButton(icon: ImageVector, label: String, onClick: () -> Unit, tint: Color = fc.ink) {
    IconButton(onClick = onClick, modifier = Modifier.size(48.dp)) { Icon(icon, label, Modifier.size(22.dp), tint) }
}
@Composable fun Eyebrow(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier, color = fc.secondary, style = MaterialTheme.typography.labelMedium)
}
@Composable fun SectionTitle(title: String, trailing: String? = null, onClick: (() -> Unit)? = null) {
    Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 12.dp, top = 14.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
        if (trailing != null) {
            if (onClick != null) TextButton(onClick) { Text(trailing, style = MaterialTheme.typography.labelMedium) }
            else Text(trailing, Modifier.padding(end = 8.dp), color = fc.secondary, style = MaterialTheme.typography.bodySmall)
        }
    }
}
@Composable fun Header(title: String, onDevice: () -> Unit, onPalette: () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 68.dp).padding(start = 20.dp, end = 8.dp, top = 4.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = MaterialTheme.typography.titleLarge)
            Spacer(Modifier.width(8.dp))
            Text("预览", Modifier.clip(RoundedCornerShape(5.dp)).background(fc.tint).padding(horizontal = 6.dp, vertical = 2.dp),
                style = MaterialTheme.typography.bodySmall, color = fc.accent)
        }
        Row(Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClick = onDevice).heightIn(min = 48.dp).padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("工作电脑", style = MaterialTheme.typography.bodySmall, color = fc.secondary)
            Icon(Icons.Outlined.KeyboardArrowDown, null, Modifier.padding(start = 3.dp).size(16.dp), fc.secondary)
        }
        GlyphButton(Icons.Outlined.Palette, "切换设计风格", onPalette)
    }
}
@Composable fun Segments(items: List<String>, selected: Int, onSelect: (Int) -> Unit, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth().heightIn(min = 48.dp).clip(RoundedCornerShape(12.dp)).background(fc.line.copy(alpha = .6f)).padding(4.dp)) {
        items.forEachIndexed { i, label ->
            Box(Modifier.weight(1f).heightIn(min = 48.dp).clip(RoundedCornerShape(9.dp))
                .background(if (selected == i) fc.paper else Color.Transparent)
                .selectable(selected == i, role = Role.Tab, onClick = { onSelect(i) }).padding(vertical = 10.dp), contentAlignment = Alignment.Center) {
                Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelLarge,
                    color = if (selected == i) fc.ink else fc.secondary)
            }
        }
    }
}
@Composable fun RowAction(icon: ImageVector, title: String, value: String = "", subtitle: String? = null,
    onClick: () -> Unit, trailing: @Composable (() -> Unit)? = null) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).heightIn(min = 60.dp).padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, Modifier.size(21.dp), fc.secondary)
        Column(Modifier.weight(1f).padding(start = 13.dp, end = 8.dp)) {
            Text(title, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyLarge)
            if (subtitle != null) Text(subtitle, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall, color = fc.secondary)
        }
        if (trailing != null) trailing() else {
            if (value.isNotEmpty()) Text(value, Modifier.widthIn(max = 130.dp), maxLines = 1, overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyMedium, color = fc.secondary)
            Icon(Icons.Outlined.ChevronRight, null, Modifier.size(20.dp), fc.faint)
        }
    }
}
@Composable fun CardGroup(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(fc.paper), content = content)
}
@Composable fun Hairline(modifier: Modifier = Modifier) { HorizontalDivider(modifier, color = fc.line, thickness = .5.dp) }
@Composable fun EmptyState(title: String, detail: String, action: String? = null, onClick: () -> Unit = {}) {
    Column(Modifier.fillMaxWidth().padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Icon(Icons.Outlined.Inbox, null, Modifier.size(32.dp), fc.faint)
        Text(title, Modifier.padding(top = 12.dp), style = MaterialTheme.typography.titleMedium)
        Text(detail, Modifier.padding(top = 6.dp), style = MaterialTheme.typography.bodyMedium, color = fc.secondary)
        if (action != null) TextButton(onClick) { Text(action) }
    }
}
