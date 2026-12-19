package cn.oxfactory.mobile.preview

import org.junit.Assert.*
import org.junit.Test

class LinkTapGestureTest {
    private val link=Any()
    private fun gesture()=LinkTapGesture(8f,500).also{it.down(10f,20f,100,link)}
    @Test fun shortSameLinkOpensOnlyOnce() { val g=gesture();assertTrue(g.up(11f,21f,200,link));assertFalse(g.up(11f,21f,201,link)) }
    @Test fun longPressNeverNavigates() { assertFalse(gesture().up(10f,20f,600,link)) }
    @Test fun scrollCannotComeBackAndAccidentallyOpen() { val g=gesture();g.move(10f,50f);g.move(10f,20f);assertFalse(g.up(10f,20f,300,link)) }
    @Test fun releaseMovementAlsoCancels() { assertFalse(gesture().up(50f,20f,200,link)) }
    @Test fun streamingReplacementCannotOpenAnotherSpan() { assertFalse(gesture().up(10f,20f,200,Any())) }
    @Test fun blankSpaceSelectionAndCancelDoNotOpen() {
        val g=gesture();g.cancel();assertFalse(g.up(10f,20f,200,link));g.down(10f,20f,200,null);assertFalse(g.up(10f,20f,250,link))
    }
    @Test fun negativeElapsedDoesNotNavigate() { assertFalse(gesture().up(10f,20f,90,link)) }
}
