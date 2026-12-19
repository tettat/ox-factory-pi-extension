package cn.oxfactory.mobile.preview

import org.junit.Assert.assertEquals
import org.junit.Test

class TokenFormattingTest {
    @Test fun largeCountsStayCompactWithoutChangingExistingUnits() {
        assertEquals("87.11B",formatTokens(87_111_111_110))
        assertEquals("1.00B",formatTokens(1_000_000_000))
        assertEquals("1.23T",formatTokens(1_234_000_000_000))
        assertEquals("9.22e+18",formatTokens(Long.MAX_VALUE))
        assertEquals("3.24M",formatTokens(3_240_000))
        assertEquals("380.0K",formatTokens(380_000))
        assertEquals("42",formatTokens(42))
    }
    @Test fun unitsAreStableUnderOtherDeviceLocales() {
        val old=java.util.Locale.getDefault()
        try {java.util.Locale.setDefault(java.util.Locale.GERMANY);assertEquals("64.12B",formatTokens(64_123_456_789))}
        finally {java.util.Locale.setDefault(old)}
    }
}
