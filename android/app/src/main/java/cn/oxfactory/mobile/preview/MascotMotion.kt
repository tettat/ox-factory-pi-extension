package cn.oxfactory.mobile.preview

import kotlin.math.PI
import kotlin.math.cos

// Small, deterministic native timelines for the three bundled PC illustrations.
// Deliberately not a general CSS engine; no external SVG input is accepted.
data class Pose(val x: Float = 0f, val y: Float = 0f, val rotation: Float = 0f,
    val scale: Float = 1f, val alpha: Float = 1f)

fun phase(seconds: Double, period: Double): Float = (((seconds % period) + period) % period / period).toFloat()
fun wave(seconds: Double, period: Double): Float = ((1 - cos(phase(seconds, period) * 2 * PI)) / 2).toFloat()

private fun keyframes(p: Float, frames: List<Pair<Float, Pose>>): Pose {
    val (index, _) = frames.withIndex().firstOrNull { p <= it.value.first } ?: return frames.last().second
    if (index == 0) return frames.first().second
    val (a, from) = frames[index - 1]; val (b, to) = frames[index]
    val t = ((p - a) / (b - a)).coerceIn(0f, 1f)
    fun mix(x: Float, y: Float) = x + (y - x) * t
    return Pose(mix(from.x, to.x), mix(from.y, to.y), mix(from.rotation, to.rotation),
        mix(from.scale, to.scale), mix(from.alpha, to.alpha))
}

fun calfPose(seconds: Double, arrival: Double, reduced: Boolean, park: Pose): Pose {
    if (reduced) return park
    return keyframes(phase(seconds - arrival, 6.0), listOf(
        0f to Pose(y = -4f, scale = .43f, alpha = 0f),
        .1f to Pose(-2f, 7f, scale = .47f),
        .35f to Pose(-11f, 35f, scale = .58f),
        .8f to Pose(-29f, 98f, scale = .85f),
        .96f to Pose(-36f, 116f, scale = .95f, alpha = 0f),
        1f to Pose(-36f, 116f, scale = .95f, alpha = 0f)))
}

fun grazingPose(seconds: Double, horse: Boolean, reduced: Boolean): Pose {
    if (reduced) return Pose(y = 43f, rotation = 46f)
    val p = phase(seconds + if (horse) 2.0 else 0.0, 6.0)
    // Gentle cosine easing around the two transitions; long dwell keeps it calm.
    val amount = when {
        p < .12f -> 0f
        p < .28f -> ((1 - cos((p - .12) / .16 * PI)) / 2).toFloat()
        p < .8f -> 1f
        p < .92f -> ((1 + cos((p - .8) / .12 * PI)) / 2).toFloat()
        else -> 0f
    }
    return Pose(y = 5f + 38f * amount, rotation = 46f * amount)
}
