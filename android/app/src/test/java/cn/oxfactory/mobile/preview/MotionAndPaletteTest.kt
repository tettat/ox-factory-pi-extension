package cn.oxfactory.mobile.preview

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import org.junit.Assert.*
import org.junit.Test
import kotlin.math.max
import kotlin.math.min

class MotionAndPaletteTest {
    private fun contrast(a: Color, b: Color): Float {
        val x = a.luminance(); val y = b.luminance()
        return (max(x, y) + .05f) / (min(x, y) + .05f)
    }
    @Test fun paletteKeysAreStableAndUnique() {
        assertEquals(6, palettes.map { it.key }.distinct().size)
        assertEquals("green", paletteFor("unknown").key)
        assertEquals("night", paletteFor("night").key)
    }
    @Test fun ordinaryTextContrastIsAtLeastFourPointFive() {
        palettes.forEach { p ->
            val c = p.colors
            listOf(c.canvas, c.paper).forEach { background ->
                listOf(c.ink, c.secondary, c.faint, c.accent).forEach { foreground ->
                    assertTrue("${p.key}: ${contrast(foreground, background)}", contrast(foreground, background) >= 4.5f)
                }
            }
            assertTrue("${p.key}: unread/send", contrast(c.onAccent, c.accent) >= 4.5f)
            assertTrue("${p.key}: bubble", contrast(c.ink, c.tint) >= 4.5f)
            assertTrue("${p.key}: selected label", contrast(c.accent, c.tint) >= 4.5f)
        }
    }
    @Test fun phaseWrapsNegativeAndLongTimes() {
        assertEquals(.75f, phase(-1.5, 6.0), .0001f)
        assertEquals(.25f, phase(6001.5, 6.0), .0001f)
    }
    @Test fun reducedMotionParksCalves() {
        val park = Pose(-20f, 62f, scale = .71f)
        assertEquals(park, calfPose(100.0, -3.0, true, park))
        assertEquals(park, calfPose(10000.0, -3.0, true, park))
    }
    @Test fun animationIsBoundedAndCyclic() {
        for (i in 0..1000) {
            val p = calfPose(i / 100.0, -1.5, false, Pose())
            assertTrue(p.alpha in 0f..1f && p.scale in .43f.. .95f)
            assertTrue(p.x in -36f..0f && p.y in -4f..116f)
        }
        val a = calfPose(1.5, 0.0, false, Pose())
        val b = calfPose(7.5, 0.0, false, Pose())
        assertEquals(a, b)
    }
    @Test fun grazingStillShowsIntentionalRestingPose() {
        assertEquals(Pose(y = 43f, rotation = 46f), grazingPose(0.0, false, true))
        assertEquals(Pose(y = 43f, rotation = 46f), grazingPose(80.0, true, true))
        assertNotEquals(grazingPose(0.0, false, false), grazingPose(0.0, true, false))
    }
}
