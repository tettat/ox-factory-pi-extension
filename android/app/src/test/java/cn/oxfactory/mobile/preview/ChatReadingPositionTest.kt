package cn.oxfactory.mobile.preview

import org.junit.Assert.*
import org.junit.Test

class ChatReadingPositionTest {
    private val base=ReadingLayout(0,500,1080,1800,false,listOf(ReadingItem("long",4000)))
    @Test fun longBubbleGrowthKeepsReadLinesStable() {
        assertEquals(800,readingHeightAdjustment(base,base.copy(items=listOf(ReadingItem("long",4800))),72))
        assertEquals(-800,readingHeightAdjustment(base,base.copy(items=listOf(ReadingItem("long",3200))),72))
    }
    @Test fun bottomReaderGesturesAndResizingAreNotOverridden() {
        val grown=base.copy(items=listOf(ReadingItem("long",4800)))
        assertEquals(0,readingHeightAdjustment(base.copy(offset=0),grown,72))
        assertEquals(0,readingHeightAdjustment(base,grown.copy(scrolling=true),72))
        assertEquals(0,readingHeightAdjustment(base.copy(scrolling=true),grown,72))
        assertEquals(0,readingHeightAdjustment(base,grown.copy(width=800),72))
        assertEquals(0,readingHeightAdjustment(base,grown.copy(height=900),72))
    }
    @Test fun stableKeysSurviveNewRepliesWithoutCountingNewBubblesAsGrowth() {
        val a=base.copy(index=2,items=listOf(ReadingItem("a",100),ReadingItem("b",500)))
        assertEquals(150,readingHeightAdjustment(a,a.copy(index=3,items=listOf(ReadingItem("a",150),ReadingItem("b",600),ReadingItem("c",800))),72))
        assertEquals(0,readingHeightAdjustment(a,a.copy(items=listOf(ReadingItem("b",700))),72))
        assertEquals(0,readingHeightAdjustment(null,a,72))
    }
    @Test fun followUsesPositionBeforeInsertionNotTheShiftedIndex() {
        val bottom=base.copy(offset=0)
        val inserted=bottom.copy(index=1)
        assertTrue(followInsertedReply(bottom,inserted,72))
        assertFalse(followInsertedReply(base,inserted,72))
        assertFalse(followInsertedReply(bottom.copy(scrolling=true),inserted,72))
        assertFalse(followInsertedReply(bottom,inserted.copy(scrolling=true),72))
        assertFalse(followInsertedReply(null,inserted,72))
    }
}
