package cn.oxfactory.mobile.preview

import android.animation.ValueAnimator
import android.database.ContentObserver
import android.graphics.Canvas as NativeCanvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Xml
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Sync
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.core.graphics.PathParser
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import org.xmlpull.v1.XmlPullParser
import java.io.InputStream
import kotlin.math.min

val LocalReduceLoadingMotion = staticCompositionLocalOf { false }

@Composable private fun loadingMotionActive(): Boolean {
    val owner = LocalLifecycleOwner.current
    val resolver = LocalContext.current.contentResolver
    // Read the setting in the observer: ValueAnimator's per-process cache can
    // lag the settings notification, otherwise a 0-scale update may be missed.
    fun systemEnabled() = runCatching {
        Settings.Global.getFloat(resolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f
    }.getOrElse { ValueAnimator.areAnimatorsEnabled() }
    var foreground by remember(owner) { mutableStateOf(owner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) }
    var enabled by remember { mutableStateOf(systemEnabled()) }
    DisposableEffect(owner, resolver) {
        val listener = LifecycleEventObserver { _, _ ->
            foreground = owner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
            enabled = systemEnabled()
        }
        val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
            override fun onChange(selfChange: Boolean) { enabled = systemEnabled() }
        }
        owner.lifecycle.addObserver(listener)
        resolver.registerContentObserver(Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE), false, observer)
        onDispose { owner.lifecycle.removeObserver(listener); resolver.unregisterContentObserver(observer) }
    }
    return foreground && enabled && !LocalReduceLoadingMotion.current
}

@Composable fun TinyRefresh(modifier: Modifier = Modifier) {
    val active = loadingMotionActive()
    Box(modifier.size(48.dp).semantics { contentDescription = "正在刷新"; progressBarRangeInfo = ProgressBarRangeInfo.Indeterminate },
        contentAlignment = androidx.compose.ui.Alignment.Center) {
        if (active) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 1.5.dp)
        else Icon(Icons.Outlined.Sync, null, Modifier.size(16.dp), fc.accent)
    }
}

private data class SvgStyle(val fill: Int? = android.graphics.Color.BLACK, val stroke: Int? = null,
    val width: Float = 1f, val alpha: Float = 1f, val round: Boolean = false)
private data class SvgTransform(val name: String, val values: List<Float>)
private data class SvgNode(val classes: Set<String>, val horse: Boolean, val path: Path?,
    val fill: Paint?, val stroke: Paint?, val transforms: List<SvgTransform>, val arrival: Double,
    val park: Pose, val children: MutableList<SvgNode> = mutableListOf())
private data class MascotAsset(val width: Float, val height: Float, val root: SvgNode)
private val numbers = Regex("[-+]?(?:\\d*\\.)?\\d+(?:[eE][-+]?\\d+)?")
private val transforms = Regex("(translate|rotate|scale)\\(([^)]*)\\)")
private fun parseColor(s: String): Int? = if (s == "none") null else android.graphics.Color.parseColor(s)

private fun parseAsset(stream: InputStream): MascotAsset {
    val parser = Xml.newPullParser().apply { setInput(stream, "UTF-8") }
    val root = SvgNode(emptySet(), false, null, null, null, emptyList(), 0.0, Pose())
    val stack = mutableListOf(root to SvgStyle())
    var width = 640f; var height = 240f
    while (parser.eventType != XmlPullParser.END_DOCUMENT) {
        val tag = parser.name
        if (parser.eventType == XmlPullParser.START_TAG && tag == "svg") {
            val v = numbers.findAll(parser.getAttributeValue(null, "viewBox")).map { it.value.toFloat() }.toList()
            width = v[2]; height = v[3]
        } else if (parser.eventType == XmlPullParser.START_TAG && tag in setOf("g", "path", "ellipse", "circle", "rect")) {
            fun attr(n: String) = parser.getAttributeValue(null, n)
            fun num(n: String, default: Float = 0f) = attr(n)?.toFloat() ?: default
            val (parent, inherited) = stack.last()
            val classes = (attr("class") ?: "").split(Regex("\\s+")).toSet()
            val ink = "ink" in classes
            val style = SvgStyle(
                attr("fill")?.let(::parseColor) ?: inherited.fill,
                if (attr("stroke") != null) parseColor(attr("stroke")) else if (ink) 0xFF514737.toInt() else inherited.stroke,
                num("stroke-width", if (ink) 2.3f else inherited.width),
                inherited.alpha * num("opacity", 1f), ink || attr("stroke-linecap") == "round" || inherited.round)
            // "none" must override inheritance (including an inherited non-null fill).
            val fill = if (attr("fill") == "none") null else style.fill
            val actualStyle = style.copy(fill = fill)
            val path = when (tag) {
                "path" -> PathParser.createPathFromPathData(attr("d"))
                "circle", "ellipse" -> Path().apply {
                    val rx = num("rx", num("r")); val ry = num("ry", num("r"))
                    addOval(RectF(num("cx") - rx, num("cy") - ry, num("cx") + rx, num("cy") + ry), Path.Direction.CW)
                }
                "rect" -> Path().apply {
                    addRoundRect(RectF(num("x"), num("y"), num("x") + num("width"), num("y") + num("height")), num("rx"), num("ry", num("rx")), Path.Direction.CW)
                }
                else -> null
            }
            fun paint(color: Int?, stroke: Boolean) = color?.let { Paint(Paint.ANTI_ALIAS_FLAG).apply {
                this.color = it; alpha = (actualStyle.alpha * 255).toInt().coerceIn(0, 255)
                this.style = if (stroke) Paint.Style.STROKE else Paint.Style.FILL
                strokeWidth = actualStyle.width
                if (actualStyle.round) { strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
            } }
            val css = (attr("style") ?: "").split(';').mapNotNull {
                val bits = it.split(':', limit = 2); if (bits.size == 2) bits[0].trim() to bits[1].trim() else null
            }.toMap()
            fun variable(n: String, default: Float = 0f) = css[n]?.let { numbers.find(it)?.value?.toFloat() } ?: default
            val node = SvgNode(classes, parent.horse || "horse" in classes, path, paint(fill, false), paint(actualStyle.stroke, true),
                transforms.findAll(attr("transform") ?: "").map { m -> SvgTransform(m.groupValues[1], numbers.findAll(m.groupValues[2]).map { it.value.toFloat() }.toList()) }.toList(),
                variable("--arrival").toDouble(), Pose(variable("--park-x"), variable("--park-y"), scale = variable("--park-scale", 1f)))
            parent.children.add(node)
            if (tag == "g") stack.add(node to actualStyle)
        } else if (parser.eventType == XmlPullParser.END_TAG && tag == "g") stack.removeAt(stack.lastIndex)
        parser.next()
    }
    return MascotAsset(width, height, root)
}

private fun NativeCanvas.applyPose(p: Pose, px: Float = 0f, py: Float = 0f) {
    translate(p.x, p.y); rotate(p.rotation, px, py); scale(p.scale, p.scale)
}

private fun NativeCanvas.drawNode(n: SvgNode, seconds: Double, graze: Boolean, still: Boolean, opacity: Float = 1f) {
    val c = n.classes
    if (("grass" in c && !graze) || (("dust" in c || "ground" in c) && (graze || still))) return
    save()
    for (t in n.transforms) when (t.name) {
        "translate" -> translate(t.values[0], t.values.getOrElse(1) { 0f })
        "scale" -> scale(t.values[0], t.values.getOrElse(1) { t.values[0] })
        "rotate" -> rotate(t.values[0], t.values.getOrElse(1) { 0f }, t.values.getOrElse(2) { 0f })
    }
    var alpha = opacity
    val step = wave(seconds, .72)
    when {
        "convoy" in c -> {
            val p = calfPose(seconds, n.arrival, still, n.park)
            applyPose(p); alpha *= p.alpha
        }
        "head" in c && graze -> applyPose(grazingPose(seconds, n.horse, still), 133f, 100f)
    }
    if (!still) {
        when {
            "body" in c -> translate(0f, if (graze) wave(seconds, 3.0) else -6f * wave(seconds + if (n.horse) .17 else 0.0, .72))
            "leg" in c && !graze -> rotate(-23f + 46f * wave(seconds + if ("rear" in c) .36 else 0.0, .72))
            "tail" in c -> rotate(17f * wave(seconds, 2.0), 56f, 116f)
            "head" in c && !graze -> rotate(-3f * step, 133f, 100f)
            "jaw" in c && graze || "grass-bite" in c && graze -> translate(wave(seconds, .45), 1.6f * wave(seconds, .45))
            "ground" in c -> translate(-36f * phase(seconds, .65), 0f)
            "dust" in c -> {
                val p = phase(seconds, .72); translate(8f - 28f * p, -7f * p); scale(.7f + .4f * p, .7f + .4f * p)
                alpha *= if (p < .3f) p / .3f * .4f else (1 - p) / .7f * .4f
            }
            "front-calf" in c -> { translate(0f, -2f * wave(seconds, .5)); rotate(-1f + 2f * wave(seconds, .5)) }
            "front-hoof" in c -> translate(0f, -4f * wave(seconds + if ("other" in c) .25 else 0.0, .5))
        }
        if ("eye" in c) {
            val p = phase(seconds, 4.6)
            val amount = if (p in .42f.. .46f) 1f - .9f * (1f - kotlin.math.abs(p - .44f) / .02f) else 1f
            val truck = n.children.any { it.path?.let { path -> val b = RectF(); path.computeBounds(b, true); b.top < 0 } == true }
            scale(1f, amount, if (truck) 0f else 152f, if (truck) -68f else 78f)
        }
    }
    n.path?.let { path ->
        for (paint in listOfNotNull(n.fill, n.stroke)) {
            val savedAlpha = paint.alpha; paint.alpha = (savedAlpha * alpha).toInt().coerceIn(0, 255)
            drawPath(path, paint); paint.alpha = savedAlpha
        }
    }
    n.children.forEach { drawNode(it, seconds, graze, still, alpha) }
    restore()
}

@Composable fun FactoryMascot(variant: String, modifier: Modifier = Modifier) {
    // Only these checked-in assets can be loaded. CSS is never executed.
    val safe = variant.takeIf { it in setOf("running", "grazing", "cow-truck") } ?: "running"
    val assets = LocalContext.current.assets
    val parsed = remember(safe) { runCatching { assets.open("mascots/$safe.svg").use(::parseAsset) }.getOrNull() }
    if (parsed == null) { TinyRefresh(modifier); return }
    val active = loadingMotionActive()
    var seconds by remember { mutableDoubleStateOf(0.0) }
    LaunchedEffect(active) {
        if (active) {
            var last = 0L
            while (isActive) {
                withFrameNanos { now -> if (last != 0L) seconds += (now - last) / 1_000_000_000.0; last = now }
                delay(32) // Around 30 draws/s; only this Canvas reads the clock, not the page layout.
            }
        }
    }
    Canvas(modifier.clearAndSetSemantics { }) {
        val scale = min(size.width / parsed.width, size.height / parsed.height)
        drawIntoCanvas { canvas ->
            val n = canvas.nativeCanvas
            n.save(); n.translate((size.width - parsed.width * scale) / 2, (size.height - parsed.height * scale) / 2)
            n.scale(scale, scale)
            n.drawNode(parsed.root, seconds, safe == "grazing", !active)
            n.restore()
        }
    }
}
