package cn.oxfactory.mobile.preview

import org.junit.Assert.*
import org.junit.Test

class ConnectionFeedbackTest {
    @Test fun automaticTransportAndServerRetriesDoNotAnnounceRepeatedErrors() {
        for (status in listOf(null, 403, 408, 429, 500, 502, 503)) {
            assertFalse("Automatic failure $status interrupted reading", announceConnectionFailure(false, status))
        }
    }

    @Test fun explicitRefreshAlwaysRetainsActionableFailureFeedback() {
        for (status in listOf(null, 401, 403, 408, 429, 500, 502, 503)) {
            assertTrue("Manual failure $status was hidden", announceConnectionFailure(true, status))
        }
    }

    @Test fun expiredSessionStillAnnouncesWithoutAnyUserAction() {
        assertTrue(announceConnectionFailure(false, 401))
    }
}
