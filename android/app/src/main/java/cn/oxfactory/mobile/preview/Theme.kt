package cn.oxfactory.mobile.preview

import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

data class FactoryColors(
    val canvas: Color, val paper: Color, val ink: Color, val secondary: Color,
    val faint: Color, val line: Color, val accent: Color, val tint: Color,
    val amber: Color = Color(0xFF96631D), val danger: Color = Color(0xFFB34436),
    val onAccent: Color = Color.White, val dark: Boolean = false
)
val Green = FactoryColors(Color(0xFFF6F7F3), Color.White, Color(0xFF243A30), Color(0xFF65746A),
    Color(0xFF637267), Color(0xFFE3E8E1), Color(0xFF295C46), Color(0xFFE8EFE4))
val Blue = FactoryColors(Color(0xFFF6F7F9), Color.White, Color(0xFF242D3A), Color(0xFF657082),
    Color(0xFF626D7E), Color(0xFFE2E6EC), Color(0xFF2C5FDB), Color(0xFFE8EEFC))
val PaperBlue = FactoryColors(Color(0xFFF5EFDF), Color(0xFFFFFCF3), Color(0xFF463E32), Color(0xFF71634E),
    Color(0xFF75664F), Color(0xFFD8CEB7), Color(0xFF355F80), Color(0xFFE1E9E8))
val Graphite = FactoryColors(Color(0xFFF4F3F0), Color(0xFFFFFEFC), Color(0xFF2E2E2B), Color(0xFF686760),
    Color(0xFF6B6962), Color(0xFFE0DED7), Color(0xFF484840), Color(0xFFE8E7E1))
val Terra = FactoryColors(Color(0xFFFAF5F0), Color(0xFFFFFCF9), Color(0xFF3C302D), Color(0xFF78665D),
    Color(0xFF7C675E), Color(0xFFE9DCD1), Color(0xFF9B4C37), Color(0xFFF2E2D8))
val Night = FactoryColors(Color(0xFF131C24), Color(0xFF1D2933), Color(0xFFE6EDF1), Color(0xFFACBAC5),
    Color(0xFFA7B5C0), Color(0xFF34434F), Color(0xFF9DC8EB), Color(0xFF2B4256),
    amber = Color(0xFFE4BE7C), danger = Color(0xFFFFABA3), onAccent = Color(0xFF152B3C), dark = true)
data class Palette(val key: String, val label: String, val detail: String, val colors: FactoryColors)
val palettes = listOf(
    Palette("green", "工厂绿", "温和、有秩序", Green),
    Palette("blue", "石墨蓝", "清晰、偏工具感", Blue),
    Palette("paper", "暖纸蓝", "纸张底色，呼应 PC 手绘牛马", PaperBlue),
    Palette("graphite", "暖石墨", "近黑白，让消息成为主角", Graphite),
    Palette("terra", "赤陶", "暖色点缀，不铺满整个页面", Terra),
    Palette("night", "深色夜航", "低亮度分层，不是简单反色", Night)
)
fun paletteFor(key: String?) = palettes.firstOrNull { it.key == key } ?: palettes.first()
val LocalFactoryColors = staticCompositionLocalOf { Green }
val fc: FactoryColors @Composable get() = LocalFactoryColors.current
private val type = Typography(
    headlineLarge = TextStyle(fontSize = 32.sp, lineHeight = 38.sp, fontWeight = FontWeight.Bold),
    headlineMedium = TextStyle(fontSize = 26.sp, lineHeight = 34.sp, fontWeight = FontWeight.Bold),
    titleLarge = TextStyle(fontSize = 20.sp, lineHeight = 28.sp, fontWeight = FontWeight.SemiBold),
    titleMedium = TextStyle(fontSize = 16.sp, lineHeight = 24.sp, fontWeight = FontWeight.SemiBold),
    bodyLarge = TextStyle(fontSize = 16.sp, lineHeight = 26.sp),
    bodyMedium = TextStyle(fontSize = 14.sp, lineHeight = 22.sp),
    bodySmall = TextStyle(fontSize = 12.sp, lineHeight = 18.sp),
    labelLarge = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium),
    labelMedium = TextStyle(fontSize = 12.sp, lineHeight = 18.sp, fontWeight = FontWeight.Medium)
)
@Composable fun FactoryTheme(key: String, content: @Composable () -> Unit) {
    val c = paletteFor(key).colors
    val base = if (c.dark) darkColorScheme() else lightColorScheme()
    CompositionLocalProvider(LocalFactoryColors provides c) {
        MaterialTheme(colorScheme = base.copy(primary = c.accent, onPrimary = c.onAccent,
            primaryContainer = c.tint, onPrimaryContainer = c.accent,
            secondary = c.accent, onSecondary = c.onAccent, secondaryContainer = c.tint, onSecondaryContainer = c.ink,
            tertiary = c.accent, onTertiary = c.onAccent, tertiaryContainer = c.tint, onTertiaryContainer = c.ink,
            background = c.canvas, onBackground = c.ink, surface = c.paper,
            onSurface = c.ink, surfaceVariant = c.tint, onSurfaceVariant = c.secondary,
            surfaceTint = c.accent, surfaceContainerLowest = c.canvas, surfaceContainerLow = c.paper,
            surfaceContainer = c.paper, surfaceContainerHigh = c.tint, surfaceContainerHighest = c.line,
            outline = c.faint, outlineVariant = c.line, error = c.danger), typography = type, content = content)
    }
}
