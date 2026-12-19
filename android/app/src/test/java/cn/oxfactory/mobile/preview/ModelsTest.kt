package cn.oxfactory.mobile.preview

import org.junit.Assert.*
import org.junit.Test

class ModelsTest {
    @Test fun cacheIsNotAddedTwice() { assertEquals(3_240_000L, sampleUsage.total); assertEquals(1_910_000f / 2_860_000f, sampleUsage.cacheRatio, .00001f) }
    @Test fun emptyUsageDoesNotDivideByZero() { assertEquals(0f, Usage(0, 0, 0).cacheRatio, 0f) }
    @Test(expected = IllegalArgumentException::class) fun cacheCannotExceedInput() { Usage(1, 0, 2) }
    @Test fun unreadFilter() { assertEquals(listOf("genta", "baola"), filterWorkers(workers, "", 1).map { it.id }) }
    @Test fun collapsedNotInMainList() { assertFalse(filterWorkers(workers, "", 0).any { it.grouped }) }
    @Test fun longNameStillSearchable() { assertEquals("xiaolan", filterWorkers(workers, "多语言", 0).single().id) }
    @Test fun followsFilter() { assertTrue(filterWorkers(workers, "", 2).all { it.followed }) }
    @Test fun whitespaceSearch() { assertEquals("genta", filterWorkers(workers, "  元太  ", 0).single().id) }
    @Test fun emptyAndHugeDraftsAreRejected() { assertFalse(validDraft(" \n")); assertFalse(validDraft("a".repeat(20_001))); assertTrue(validDraft("可以")) }
    @Test fun tokenFormatting() { assertEquals("3.24M", formatTokens(3_240_000)); assertEquals("380.0K", formatTokens(380_000)); assertEquals("42", formatTokens(42)) }
}
