package cn.oxfactory.mobile.preview

import org.junit.Assert.*
import org.junit.Test

class UsagePolicyTest {
    @Test fun slowReadPollingIsBoundedAndDoesNotHammerTheRelay() {
        assertEquals(listOf(1000L,1000L,2000L,2000L,4000L,4000L),(0..5).map(::usageReceiptDelay))
        assertEquals(4000L,usageReceiptDelay(Int.MAX_VALUE))
        var elapsed=0L;var requests=0
        while(elapsed<45_000) {elapsed+=usageReceiptDelay(requests);requests++}
        assertTrue(requests<=14)
    }
    @Test fun cacheIsFreshOnlyForOneMinuteAndClockRollbackCannotExtendIt() {
        assertFalse(usageCacheFresh(0,1000));assertFalse(usageCacheFresh(2000,1000))
        assertTrue(usageCacheFresh(1000,60999));assertFalse(usageCacheFresh(1000,61000))
    }
    @Test fun cacheKeySeparatesAccountDeviceRangeAndFactoryDate() {
        val original=usageCacheKey("account","device",7,"2026-11-02")
        assertEquals(original,usageCacheKey("account","device",7,"2026-11-02"))
        assertEquals(5,setOf(original,usageCacheKey("other","device",7,"2026-11-02"),usageCacheKey("account","other",7,"2026-11-02"),usageCacheKey("account","device",30,"2026-11-02"),usageCacheKey("account","device",7,"2026-11-03")).size)
    }
}
